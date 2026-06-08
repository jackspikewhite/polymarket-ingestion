import { supabase } from './db.js';
import { validateTrade } from './validate.js';

const TRADES_BASE_URL =
  'https://data-api.polymarket.com/trades?limit=1000&takerOnly=false';

function mapTrade(record) {
  const price = record.price != null ? parseFloat(record.price) : NaN;
  const sizeShares = record.size != null ? parseFloat(record.size) : NaN;
  const sizeUsd = Math.round(price * sizeShares * 100) / 100;

  let timestamp = null;
  if (record.timestamp != null) {
    const ts = typeof record.timestamp === 'number'
      ? record.timestamp
      : parseInt(record.timestamp, 10);
    if (!Number.isNaN(ts)) {
      timestamp = new Date(ts * 1000).toISOString();
    }
  }

  const side = record.side?.toUpperCase() ?? null;
  const outcome = record.outcome ?? null;

  return {
    transaction_hash: record.transactionHash ?? null,
    condition_id: record.conditionId ?? null,
    proxy_wallet: record.proxyWallet ? record.proxyWallet.toLowerCase() : null,
    side,
    outcome,
    price,
    size_shares: sizeShares,
    size_usd: sizeUsd,
    timestamp,
  };
}

function getTradeUnixTimestamp(record) {
  if (record.timestamp == null) return null;
  const ts = typeof record.timestamp === 'number'
    ? record.timestamp
    : parseInt(record.timestamp, 10);
  return Number.isNaN(ts) ? null : ts;
}

const TRADE_PAGE_DELAY_MS = 250;
const TRADE_MAX_RETRIES = 6;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchTradePage(url, before) {
  const cursorLabel = before != null ? `before=${before}` : 'latest';

  for (let attempt = 0; attempt <= TRADE_MAX_RETRIES; attempt++) {
    try {
      console.log(`[trades] fetch() url=${url} ${cursorLabel}`);
      const response = await fetch(url);
      console.log(`[trades] fetch() response status=${response.status} ${cursorLabel}`);

      if (response.ok) {
        return { ok: true, records: await response.json() };
      }

      if (response.status === 429 && attempt < TRADE_MAX_RETRIES) {
        const delay = Math.min(1000 * 2 ** attempt, 30_000);
        console.warn(
          `[trades] Rate limited ${cursorLabel}, retry ${attempt + 1}/${TRADE_MAX_RETRIES} in ${delay}ms`
        );
        await sleep(delay);
        continue;
      }

      const body = await response.text();
      console.error(
        `[trades] HTTP ${response.status} ${cursorLabel}: ${response.statusText}`,
        body
      );
      return {
        ok: false,
        status: response.status,
        statusText: response.statusText,
        body,
      };
    } catch (err) {
      console.log(`[trades] fetch() error url=${url} ${cursorLabel}: ${err.message}`);
      if (attempt < TRADE_MAX_RETRIES) {
        const delay = Math.min(1000 * 2 ** attempt, 30_000);
        console.warn(
          `[trades] Fetch failed ${cursorLabel}, retry ${attempt + 1}/${TRADE_MAX_RETRIES}: ${err.message}`
        );
        await sleep(delay);
        continue;
      }
      return { ok: false, error: err.message };
    }
  }

  return { ok: false, status: 429, statusText: 'Too Many Requests' };
}

async function upsertWallet(wallet, timestamp) {
  try {
    const { data: existing, error: selectError } = await supabase
      .from('wallets')
      .select('proxy_wallet, last_seen')
      .eq('proxy_wallet', wallet)
      .maybeSingle();

    if (selectError) {
      console.error(`[trades] Wallet lookup error for ${wallet}:`, selectError.message);
      return false;
    }

    if (!existing) {
      const { error: insertError } = await supabase.from('wallets').insert({
        proxy_wallet: wallet,
        first_seen: timestamp,
        last_seen: timestamp,
      });

      if (insertError) {
        console.error(`[trades] Wallet insert error for ${wallet}:`, insertError.message);
        return false;
      }
    } else {
      const existingLastSeen = existing.last_seen ? new Date(existing.last_seen).getTime() : 0;
      const tradeTime = new Date(timestamp).getTime();

      if (tradeTime > existingLastSeen) {
        const { error: updateError } = await supabase
          .from('wallets')
          .update({ last_seen: timestamp })
          .eq('proxy_wallet', wallet);

        if (updateError) {
          console.error(`[trades] Wallet update error for ${wallet}:`, updateError.message);
          return false;
        }
      }
    }

    return true;
  } catch (err) {
    console.error(`[trades] Wallet upsert error for ${wallet}:`, err.message);
    return false;
  }
}

export async function fetchAndUpsertTrades(lastOffset = 0) {
  let before = lastOffset > 0 ? lastOffset : null;
  let recordsInserted = 0;
  let recordsSkipped = 0;
  let errors = 0;
  let finalOffset = lastOffset;

  while (true) {
    const url = before != null
      ? `${TRADES_BASE_URL}&before=${before}`
      : TRADES_BASE_URL;

    const pageResult = await fetchTradePage(url, before);
    if (!pageResult.ok) {
      const detail =
        pageResult.error ??
        `${pageResult.status ?? ''} ${pageResult.statusText ?? ''}`.trim();
      const bodySuffix = pageResult.body ? ` body=${pageResult.body}` : '';
      const cursorLabel = before != null ? `before=${before}` : 'latest';
      console.error(`[trades] API error on page ${cursorLabel}: ${detail}${bodySuffix}`);
      errors++;
      break;
    }

    const records = pageResult.records;

    if (!Array.isArray(records) || records.length === 0) {
      break;
    }

    for (const record of records) {
      const trade = mapTrade(record);

      const validation = validateTrade(trade);
      if (!validation.valid) {
        console.warn(
          `[validate] Skipping trade ${trade.transaction_hash ?? 'unknown'}: ${validation.reason}`
        );
        recordsSkipped++;
        continue;
      }

      const walletOk = await upsertWallet(trade.proxy_wallet, trade.timestamp);
      if (!walletOk) {
        errors++;
      }

      try {
        const { error } = await supabase
          .from('trades')
          .upsert(trade, { onConflict: 'transaction_hash' });

        if (error) {
          console.error(
            `[trades] Upsert error for transaction_hash=${trade.transaction_hash}:`,
            error.message
          );
          errors++;
        } else {
          recordsInserted++;
        }
      } catch (err) {
        console.error(
          `[trades] Upsert error for transaction_hash=${trade.transaction_hash}:`,
          err.message
        );
        errors++;
      }
    }

    const lastRecord = records[records.length - 1];
    const lastTimestamp = getTradeUnixTimestamp(lastRecord);
    if (lastTimestamp != null) {
      finalOffset = lastTimestamp;
      before = lastTimestamp;
    }

    if (records.length < 1000) {
      break;
    }

    await sleep(TRADE_PAGE_DELAY_MS);
  }

  return { recordsInserted, recordsSkipped, finalOffset, errors };
}
