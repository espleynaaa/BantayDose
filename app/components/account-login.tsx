"use client";
import { useLanguage, LanguagePicker } from "./language";
import Image from "next/image";

import { useEffect, useState, type FormEvent } from "react";
import { Form } from "./care-forms";
import { Brand } from "./sign-in";
import { AvatarPicker, avatarSource } from "./account-avatar";
import { LoadingCapsule } from "./loading-capsule";
import { createClient } from "@/utils/supabase/client";
export function AccountDetails({ user, avatarId, onSaved }: {
  user: string;
  avatarId: unknown;
  onSaved: (message: string) => void;
}) {
  const { t } = useLanguage();
  const [profile, setProfile] = useState<{ name: string; email: string }>(),
    [message, setMessage] = useState("");
  const currentAvatar = typeof avatarId === "string" && avatarSource(avatarId) ? avatarId : "";
  const [avatarDraft, setAvatarDraft] = useState<string>();
  const selectedAvatar = avatarDraft ?? currentAvatar;
  useEffect(() => {
    let active = true;
    const c = createClient();
    Promise.all([
      c.auth.getUser(),
      c.from("care_profiles").select("full_name").eq("user_id", user).single(),
    ]).then(([auth, record]) => {
      if (active) {
        if (record.error || auth.error)
          setMessage("Could not load account details.");
        else
          setProfile({
            name: record.data.full_name,
            email: auth.data.user?.email ?? "",
          });
      }
    });
    return () => {
      active = false;
    };
  }, [user]);
  return (
    <>
      {profile && (
        <Form
          label="Save full name"
          submit={async (f) => {
            const { error } = await createClient().rpc("rename_care_profile", {
              full_name_input: f.get("name"),
            });
            if (error) throw Error(error.message);
            onSaved("Your name was updated.");
          }}
        >
          <p>{profile.email}</p>
          <label>
            {t("Full name")}
            <input
              name="name"
              defaultValue={profile.name}
              maxLength={150}
              required
            />
          </label>
        </Form>
      )}
      <Form label={currentAvatar && !selectedAvatar ? "Remove avatar" : "Save avatar"} disabled={selectedAvatar === currentAvatar}
        submit={async () => {
          const { error } = await createClient().auth.updateUser({
            data: { avatar_id: selectedAvatar || null },
          });
          if (error) throw new Error("Could not save your avatar. Try again.");
          setAvatarDraft(undefined);
          onSaved(selectedAvatar ? "Avatar saved." : "Avatar removed.");
        }}>
        <AvatarPicker selection={{
          value: selectedAvatar,
          change: setAvatarDraft,
        }} />
      </Form>
      <p role="status">{t(message)}</p>
    </>
  );
}
export function AccountLogin() {
  const { t } = useLanguage();
  const [register, setRegister] = useState(false),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email")).trim(),
      password = String(f.get("password"));
    if (register && password !== f.get("confirm")) {
      setMessage("Passwords must match.");
      return;
    }
    setBusy(true);
    try {
      const auth = createClient().auth;
      const r = register
        ? await auth.signUp({
            email,
            password,
            options: {
              emailRedirectTo:
                location.origin + location.pathname + location.search,
              data: {
                full_name: String(f.get("name")).trim(),
                ...(f.has("avatar") ? { avatar_id: f.get("avatar") } : {}),
                terms_version: "1",
                privacy_version: "1",
                accepted_at: new Date().toISOString(),
              },
            },
          })
        : await auth.signInWithPassword({ email, password });
      if (r.error) throw r.error;
      if (register && !r.data.session)
        setMessage(
          "Check your email and open the verification link to continue.",
        );
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Sign-in unavailable.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="welcome">
      <header className="welcome-header">
        <Brand />
        <LanguagePicker />
      </header>
      <main id="main" className="welcome-main">
        <section className="login-card">
          <header className="login-heading">
            <h1>{register ? t("Create your account") : t("Welcome back")}</h1>
            <Image src="/caregiver-garden.webp" width={116} height={58} alt="" />
          </header>
          <form className="email-form" onSubmit={submit}>
            {register && (
              <>
                <label>
                  {t("Full name")}
                  <input required name="name" autoComplete="name" />
                </label>
                <AvatarPicker />
              </>
            )}
            <label>
              {t("Email address")}
              <input required name="email" type="email" autoComplete="email" />
            </label>
            <label>
              {t("Password")}
              <input
                required
                name="password"
                type="password"
                minLength={register ? 8 : 1}
                autoComplete={register ? "new-password" : "current-password"}
              />
            </label>
            {register && (
              <>
                <label>
                  {t("Confirm password")}
                  <input
                    required
                    name="confirm"
                    type="password"
                    autoComplete="new-password"
                  />
                </label>
                <details>
                  <summary>{t("Terms and Privacy Policy")}</summary>
                  <p>
                    {t("Use BantayDose to coordinate care you are authorized to provide. Follow instructions from the patient’s healthcare professional. Your group stores profile details, medication schedules and activity in its Supabase database. Group administrators manage access. Assigned caregivers can see the patient’s records. Care activity stays in the group history after a caregiver leaves.")}
                  </p>
                </details>
                <label className="check">
                  <input required type="checkbox" />{t("I accept the Terms and Privacy Policy.")}
                </label>
              </>
            )}
            <button className="primary" disabled={busy}>
              {busy && <LoadingCapsule />}
              {busy ? t(register ? "Creating account…" : "Signing in…") : register ? t("Register") : t("Sign in")}
            </button>
          </form>
          <button
            className="email-toggle"
            onClick={() => {
              setRegister(!register);
              setMessage("");
            }}
          >
            {register ? t("Already registered? Sign in") : t("Create an account")}
          </button>
          {message && <p role="status">{t(message)}</p>}
        </section>
      </main>
    </div>
  );
}
