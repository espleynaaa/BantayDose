"use client";
import { useLanguage } from "./language";


import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/utils/supabase/client";
import { Brand } from "./sign-in";
import { AccountLogin } from "./account-login";
import { Platform } from "./platform";
import { LoadingCapsule } from "./loading-capsule";

export function Workspace() {
  const { t } = useLanguage();
  const [user, setUser] = useState<User | null | undefined>();
  const [error, setError] = useState("");
  const [sessionDelayed, setSessionDelayed] = useState(false);
  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) return;
    const timer = window.setTimeout(() => setSessionDelayed(true), 15000);
    try {
      const { data } = createClient().auth.onAuthStateChange((_event, session) => {
        window.clearTimeout(timer);
        setUser(session?.user ?? null);
      });
      return () => {
        window.clearTimeout(timer);
        data.subscription.unsubscribe();
      };
    } catch {
      window.clearTimeout(timer);
      const failure = window.setTimeout(() => setSessionDelayed(true), 0);
      return () => window.clearTimeout(failure);
    }
  }, []);
  async function logout() {
    setError("");
    try {
      const { error } = await createClient().auth.signOut({scope: "local"});
      if (error) throw error;
      setUser(null);
      window.history.replaceState(null, "", "/");
    } catch { setError("Couldn’t sign out. Please try again."); }
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
    return <main id="main" className="splash"><Brand/><h1>{t("Connection setup needed")}</h1><p>{t("Configure the Supabase URL and publishable key to open BantayDose.")}</p></main>;
  if (user === undefined) return (
    <main id="main" className={sessionDelayed ? "splash" : "splash splash-loading"}>
      <Brand />
      {sessionDelayed ? (
        <>
          <p role="alert">{t("We couldn’t open your workspace. Check your connection and try again.")}</p>
          <button className="primary" onClick={() => window.location.reload()}>{t("Try again")}</button>
        </>
      ) : <p className="loading-status loading-status-centered" role="status"><LoadingCapsule />{t("Opening your workspace…")}</p>}
    </main>
  );
  if (!user) return <AccountLogin/>;
  return <Platform key={user.id} user={user.id} avatarId={user.user_metadata.avatar_id} logout={logout} authError={error}/>;
}
