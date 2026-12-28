import { createBrowserClient } from "@supabase/ssr";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export const createClient = () =>
  createBrowserClient(
    supabaseUrl!,
    supabaseKey!,
    {
      global: {
        fetch: (input, init) => {
          const timeout = AbortSignal.timeout(12000);
          const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
          return fetch(input, {
            ...init,
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          });
        },
      },
    },
  );
