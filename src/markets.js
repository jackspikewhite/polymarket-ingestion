import { supabase } from './db.js';

const OPEN_MARKETS_URL =
  'https://gamma-api.polymarket.com/markets?limit=100&closed=false&order=volume_num&ascending=false&start_date_min=2024-01-01';

const CLOSED_MARKETS_URL =
  'https://gamma-api.polymarket.com/markets?limit=100&closed=true&order=volume_num&ascending=false&start_date_min=2024-01-01';

const PAGE_DELAY_MS = 250;
const MAX_RETRIES = 6;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampPrice(price) {
  if (price == null || Number.isNaN(price)) return null;
  return Math.min(1, Math.max(0, price));
}

function parseClobTokenIds(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function mapMarket(record) {
  if (!record.conditionId) return null;

  return {
    condition_id: record.conditionId,
    question: record.question ?? null,
    slug: record.slug ?? null,
    category: record.category ?? null,
    end_date: record.endDate ?? null,
    closed: record.closed ?? false,
    volume_num: record.volumeNum != null ? parseFloat(record.volumeNum) : null,
    liquidity_num: record.liquidityNum != null ? parseFloat(record.liquidityNum) : null,
    last_trade_price: clampPrice(
      record.lastTradePrice != null ? parseFloat(record.lastTradePrice) : null
    ),
    clob_token_ids: parseClobTokenIds(record.clobTokenIds),
  };
}

async function fetchMarketPage(url, offset) {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`[markets] fetch() url=${url} offset=${offset}`);
      const response = await fetch(url);
      console.log(`[markets] fetch() response status=${response.status} url=${url} offset=${offset}`);

      if (response.ok) {
        return { ok: true, records: await response.json() };
      }

      if (response.status === 422) {
        return { ok: false, stop: true, status: response.status };
      }

      if (response.status === 429 && attempt < MAX_RETRIES) {
        const delay = Math.min(1000 * 2 ** attempt, 30_000);
        console.warn(
          `[markets] Rate limited offset=${offset}, retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms`
        );
        await sleep(delay);
        continue;
      }

      return {
        ok: false,
        stop: true,
        status: response.status,
        statusText: response.statusText,
      };
    } catch (err) {
      console.log(`[markets] fetch() error url=${url} offset=${offset}: ${err.message}`);
      if (attempt < MAX_RETRIES) {
        const delay = Math.min(1000 * 2 ** attempt, 30_000);
        console.warn(
          `[markets] Fetch failed offset=${offset}, retry ${attempt + 1}/${MAX_RETRIES}: ${err.message}`
        );
        await sleep(delay);
        continue;
      }
      return { ok: false, stop: true, error: err.message };
    }
  }

  return { ok: false, stop: true, status: 429, statusText: 'Too Many Requests' };
}

async function fetchAndUpsertMarketPages(baseUrl) {
  const label = baseUrl.includes('closed=false')
    ? 'open'
    : baseUrl.includes('closed=true')
      ? 'closed'
      : 'unknown';
  console.log(`[markets] fetchAndUpsertMarketPages() entered label=${label}`);
  let offset = 0;
  let totalUpserted = 0;
  let errors = 0;

  while (true) {
    const url = `${baseUrl}&offset=${offset}`;
    const result = await fetchMarketPage(url, offset);

    if (!result.ok) {
      if (result.status === 422) {
        break;
      }
      const detail = result.error ?? `${result.status ?? ''} ${result.statusText ?? ''}`.trim();
      console.error(`[markets] API error on page offset=${offset}: ${detail}`);
      errors++;
      break;
    }

    const records = result.records;

    if (!Array.isArray(records) || records.length === 0) {
      break;
    }

    for (const record of records) {
      const mapped = mapMarket(record);
      if (!mapped) continue;

      try {
        const { error } = await supabase
          .from('markets')
          .upsert(mapped, { onConflict: 'condition_id' });

        if (error) {
          console.error(`[markets] Upsert error for condition_id=${mapped.condition_id}:`, error.message);
          errors++;
        } else {
          totalUpserted++;
        }
      } catch (err) {
        console.error(`[markets] Upsert error for condition_id=${mapped.condition_id}:`, err.message);
        errors++;
      }
    }

    if (records.length < 100) {
      break;
    }

    offset += 100;
    await sleep(PAGE_DELAY_MS);
  }

  return { totalUpserted, errors };
}

export async function fetchAndUpsertMarkets() {
  console.log('[markets] fetchAndUpsertMarkets() entered');
  const openResult = await fetchAndUpsertMarketPages(OPEN_MARKETS_URL);

  console.log('[markets] Fetching closed markets...');
  const closedResult = await fetchAndUpsertMarketPages(CLOSED_MARKETS_URL);
  console.log(`[markets] Closed markets upserted: ${closedResult.totalUpserted}`);

  return {
    totalUpserted: openResult.totalUpserted + closedResult.totalUpserted,
    errors: openResult.errors + closedResult.errors,
  };
}
