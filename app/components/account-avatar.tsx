
import { useLanguage } from "./language";
import Image from "next/image";
import { useState } from "react";
import { Check } from "lucide-react";

const portraits = [
  { id: "boy", label: "Boy" },
  { id: "girl", label: "Girl" },
  { id: "woman", label: "Woman" },
  { id: "man", label: "Man" },
  { id: "older-woman", label: "Older woman" },
  { id: "older-man", label: "Older man" },
] as const;

export function avatarSource(id: unknown) {
  const portrait = portraits.find((item) => item.id === id);
  return portrait ? `/avatars/${portrait.id}.webp` : null;
}

export function AccountAvatar({ id, size = 38 }: { id: unknown; size?: number }) {
  const source = avatarSource(id);
  if (!source) return null;
  return (
    <Image className="avatar" src={source} alt=""
      width={size} height={size} unoptimized />
  );
}

export function AvatarPicker({ label = "Choose your avatar", selection }: {
  label?: string;
  selection?: { value: string; change: (value: string) => void };
} = {}) {
  const { t } = useLanguage();
  const [internal, setInternal] = useState("");
  const selected = selection?.value ?? internal;
  const setSelected = selection?.change ?? setInternal;
  return (
    <fieldset className="avatar-picker">
      <legend>{t(label)} <span>{t("(optional)")}</span></legend>
      <div className="avatar-options">
        {portraits.map(({ id, label }) => (
          <label key={id}>
            <input type="radio" name="avatar" value={id}
              checked={selected === id} onChange={() => setSelected(id)} />
            <AccountAvatar id={id} size={56} />
            <span>{t(label)}</span>
            {selected === id && <Check className="avatar-check" size={18} aria-hidden="true" />}
          </label>
        ))}
      </div>
      {selected && <button type="button" className="clear-avatar" onClick={() => setSelected("")}>{t("Clear selection")}</button>}
    </fieldset>
  );
}
