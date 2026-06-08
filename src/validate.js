export function validateTrade(trade) {
  if (!trade.transaction_hash || trade.transaction_hash === '') {
    return { valid: false, reason: 'transaction_hash missing or empty' };
  }

  if (!trade.condition_id || trade.condition_id === '') {
    return { valid: false, reason: 'condition_id missing or empty' };
  }

  if (!trade.proxy_wallet || trade.proxy_wallet === '') {
    return { valid: false, reason: 'proxy_wallet missing or empty' };
  }

  if (typeof trade.price !== 'number' || trade.price < 0 || trade.price > 1) {
    return { valid: false, reason: 'price must be a number between 0 and 1' };
  }

  if (typeof trade.size_shares !== 'number' || trade.size_shares <= 0) {
    return { valid: false, reason: 'size_shares must be a positive number' };
  }

  if (typeof trade.size_usd !== 'number' || trade.size_usd <= 0) {
    return { valid: false, reason: 'size_usd must be a positive number' };
  }

  if (trade.side !== 'BUY' && trade.side !== 'SELL') {
    return { valid: false, reason: 'side must be exactly BUY or SELL' };
  }

  if (!trade.outcome || trade.outcome === '') {
    return { valid: false, reason: 'outcome missing or empty' };
  }

  if (!trade.timestamp) {
    return { valid: false, reason: 'timestamp missing' };
  }

  const date = new Date(trade.timestamp);
  if (Number.isNaN(date.getTime())) {
    return { valid: false, reason: 'timestamp is invalid' };
  }

  return { valid: true, reason: null };
}
