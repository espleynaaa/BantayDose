import Image from "next/image";
import type { Patient } from "../lib/platform";

export function PatientPortrait({ patient }: { patient: Patient }) {
  if (patient.details.picture) {
    return <Image className="patient-portrait" src={patient.details.picture} width={48} height={48} alt="" unoptimized />;
  }
  const words = patient.name.trim().split(/\s+/u);
  const initials = [words[0], ...(words.length > 1 ? [words[words.length - 1]] : [])]
    .map((word) => Array.from(word)[0]).join("").toLocaleUpperCase();
  return <span className="patient-portrait patient-initials" aria-hidden="true">{initials}</span>;
}
