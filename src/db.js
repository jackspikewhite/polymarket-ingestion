import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

let _supabase = null;

function createSupabaseClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;

  if (!url || !key) {
    throw new Error(
      '[db] SUPABASE_URL and SUPABASE_SERVICE_KEY must be set in .env'
    );
  }

  return createClient(url, key);
}

export const supabase = new Proxy(
  {},
  {
    get(_, prop) {
      if (!_supabase) {
        _supabase = createSupabaseClient();
      }
      const value = _supabase[prop];
      return typeof value === 'function' ? value.bind(_supabase) : value;
    },
  }
);
