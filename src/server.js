import dotenv from 'dotenv';
import express from 'express';
import { fetchAndUpsertMarkets } from './markets.js';
import { fetchAndUpsertTrades } from './trades.js';

dotenv.config();

const app = express();
const port = parseInt(process.env.PORT ?? '3000', 10);
const lastOffset = parseInt(process.env.LAST_TRADE_OFFSET ?? '0', 10) || 0;

app.get('/', (_req, res) => {
  res.type('text/plain').send('Polymarket ingestion service running');
});

async function runIngestion() {
  console.log('[server] Starting ingestion...');

  try {
    const marketsResult = await fetchAndUpsertMarkets();
    console.log(
      `[server] Markets upserted=${marketsResult.totalUpserted} errors=${marketsResult.errors}`
    );
  } catch (err) {
    console.error('[server] Markets ingestion failed:', err.message);
  }

  try {
    const tradesResult = await fetchAndUpsertTrades(lastOffset);
    console.log(
      `[server] Trades inserted=${tradesResult.recordsInserted} skipped=${tradesResult.recordsSkipped} errors=${tradesResult.errors} finalOffset=${tradesResult.finalOffset}`
    );
  } catch (err) {
    console.error('[server] Trades ingestion failed:', err.message);
  }
}

app.listen(port, () => {
  console.log(`[server] Listening on port ${port}`);

  runIngestion().catch((err) => {
    console.error('[server] Ingestion crashed unexpectedly:', err.message);
  });
});
