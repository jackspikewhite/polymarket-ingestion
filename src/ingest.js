import { supabase } from './db.js';
import { fetchAndUpsertMarkets } from './markets.js';
import { fetchAndUpsertTrades } from './trades.js';

async function getLastIngestionState() {
  try {
    const { data, error } = await supabase
      .from('ingestion_log')
      .select('last_offset, records_pulled')
      .eq('source', 'trades')
      .order('run_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error('[ingest] Failed to read last ingestion state:', error.message);
      return { lastOffset: 0, recordsPulled: null };
    }

    return {
      lastOffset: data?.last_offset ?? 0,
      recordsPulled: data?.records_pulled ?? null,
    };
  } catch (err) {
    console.error('[ingest] Failed to read last ingestion state:', err.message);
    return { lastOffset: 0, recordsPulled: null };
  }
}

async function writeIngestionLog({ source, recordsPulled, errors, lastOffset }) {
  try {
    const { error } = await supabase.from('ingestion_log').insert({
      source,
      records_pulled: recordsPulled,
      errors,
      last_offset: lastOffset,
    });

    if (error) {
      console.error('[ingest] Failed to write ingestion_log:', error.message);
    }
  } catch (err) {
    console.error('[ingest] Failed to write ingestion_log:', err.message);
  }
}

function hasSupabaseCredentials() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);
}

async function main() {
  const startTime = Date.now();
  let totalErrors = 0;

  console.log('[ingest] Starting ingestion...');

  if (!hasSupabaseCredentials()) {
    console.error(
      '[ingest] Missing Supabase credentials. Set SUPABASE_URL and SUPABASE_SERVICE_KEY in .env'
    );
    process.exit(1);
  }

  const { lastOffset: savedOffset, recordsPulled: lastRecordsPulled } =
    await getLastIngestionState();
  let lastOffset = savedOffset;
  // Unix timestamps are ~1.7e9; values below 1e9 are legacy offset-based cursors
  if (lastOffset > 0 && lastOffset < 1_000_000_000) {
    console.log(
      `[ingest] Legacy offset cursor ${lastOffset} detected; resetting to latest trades`
    );
    lastOffset = 0;
  } else if (lastRecordsPulled === 0 && lastOffset > 0) {
    console.log(
      `[ingest] Last run inserted 0 trades; resetting before timestamp from ${lastOffset} to 0`
    );
    lastOffset = 0;
  }
  if (lastOffset > 0) {
    console.log(`[ingest] Resuming trades from before timestamp ${lastOffset}`);
  } else {
    console.log('[ingest] Starting trades from latest (no before timestamp)');
  }

  let marketsUpserted = 0;
  try {
    const marketsResult = await fetchAndUpsertMarkets();
    marketsUpserted = marketsResult.totalUpserted;
    totalErrors += marketsResult.errors;
    console.log(`[ingest] Markets upserted: ${marketsUpserted}`);
  } catch (err) {
    console.error(`[ingest] Markets fetch failed: ${err.message}`);
    totalErrors++;
  }

  let tradesResult = { recordsInserted: 0, recordsSkipped: 0, finalOffset: lastOffset, errors: 0 };
  try {
    tradesResult = await fetchAndUpsertTrades(lastOffset);
    totalErrors += tradesResult.errors;
    console.log(
      `[ingest] Trades inserted: ${tradesResult.recordsInserted}, skipped: ${tradesResult.recordsSkipped}`
    );
  } catch (err) {
    console.error(`[ingest] Trades fetch failed: ${err.message}`);
    totalErrors++;
  }

  await writeIngestionLog({
    source: 'trades',
    recordsPulled: tradesResult.recordsInserted,
    errors: totalErrors,
    lastOffset: tradesResult.finalOffset,
  });

  const elapsedSeconds = ((Date.now() - startTime) / 1000).toFixed(2);

  console.log('[ingest] --- Completion Summary ---');
  console.log(`[ingest] Markets upserted: ${marketsUpserted}`);
  console.log(`[ingest] Trades inserted: ${tradesResult.recordsInserted}`);
  console.log(`[ingest] Trades skipped: ${tradesResult.recordsSkipped}`);
  console.log(`[ingest] Errors: ${totalErrors}`);
  console.log(`[ingest] Time: ${elapsedSeconds}s`);
  console.log('[ingest] Done.');
}

main().catch((err) => {
  console.error('[ingest] Unhandled error:', err.message);
  process.exit(1);
});
