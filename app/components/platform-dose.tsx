"use client";
import { useLanguage } from "./language";

import { useEffect, useRef, useState } from "react";
import {
  Clock3,
  UserRound,
  CircleCheck,
  CircleHelp,
  CircleMinus,
  Hand,
  ArrowRightLeft,
  CalendarDays,
  Activity,
  X,
} from "lucide-react";
import {
  type Act,
  type Data,
  type DoseRow,
  type Group,
  type Medication,
  type Patient,
  displayTime,
  timeZoneLabel,
} from "../lib/platform";
import { Form } from "./care-forms";
import { PatientPortrait } from "./patient-portrait";
import { LoadingCapsule } from "./loading-capsule";
type PredictionFeatures = {
  scheduled_hour: number;
  day_of_week: number;
  is_claimed: boolean;
  caregiver_completion_rate: number;
  caregiver_unconfirmed_count: number;
  caregiver_avg_delay: number;
};

function eventKnownAt(event: Data["events"][number]) {
  return Math.max(
    Date.parse(event.occurred_at),
    Date.parse(event.created_at ?? event.occurred_at),
  );
}

function predictionFeatures(
  dose: DoseRow,
  data: Data,
): PredictionFeatures | null {
  const scheduledAt = Date.parse(dose.scheduled_at);
  const now = Date.parse(data.now);
  if (
    dose.cancelled ||
    (dose.outcome && dose.outcome !== "verify") ||
    now < scheduledAt ||
    now > scheduledAt + 30 * 60_000
  )
    return null;

  const claim = data.events.find(
    (event) =>
      event.dose_id === dose.id &&
      event.kind === "claim" &&
      eventKnownAt(event) <= scheduledAt,
  );
  if (!claim) return null;

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    hour: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(new Date(scheduledAt));
  const scheduledHour = Number(
    parts.find((part) => part.type === "hour")?.value,
  );
  const weekday = parts.find((part) => part.type === "weekday")?.value;
  const dayOfWeek = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    weekday ?? "",
  );
  if (!Number.isInteger(scheduledHour) || dayOfWeek < 0) return null;

  const history = data.doses.flatMap((pastDose) => {
    if (
      pastDose.id === dose.id ||
      pastDose.cancelled ||
      !pastDose.created_at ||
      Date.parse(pastDose.created_at) > Date.parse(pastDose.scheduled_at) ||
      Date.parse(pastDose.scheduled_at) + 30 * 60_000 >= scheduledAt
    )
      return [];

    const pastClaim = data.events.find(
      (event) =>
        event.dose_id === pastDose.id &&
        event.kind === "claim" &&
        event.actor_id === claim.actor_id &&
        eventKnownAt(event) <= Date.parse(pastDose.scheduled_at) + 30 * 60_000,
    );
    if (!pastClaim) return [];

    const confirmation = data.events.find(
      (event) => event.dose_id === pastDose.id && event.kind === "confirm",
    );
    return [{ pastDose, confirmation }];
  });

  let onTimeConfirmations = 0;
  let unconfirmedCount = 0;
  const delays: number[] = [];
  for (const { pastDose, confirmation } of history) {
    const deadline = Date.parse(pastDose.scheduled_at) + 30 * 60_000;
    const knownBeforePrediction =
      confirmation && eventKnownAt(confirmation) < scheduledAt;
    const confirmedOnTime =
      knownBeforePrediction && Date.parse(confirmation.occurred_at) <= deadline;
    if (confirmedOnTime) onTimeConfirmations++;
    if (
      !knownBeforePrediction ||
      Date.parse(confirmation.occurred_at) > deadline
    )
      unconfirmedCount++;
    if (knownBeforePrediction) {
      delays.push(
        Math.max(
          0,
          (Date.parse(confirmation.occurred_at) -
            Date.parse(pastDose.scheduled_at)) /
            60_000,
        ),
      );
    }
  }

  return {
    scheduled_hour: scheduledHour,
    day_of_week: dayOfWeek,
    is_claimed: true,
    caregiver_completion_rate: history.length
      ? onTimeConfirmations / history.length
      : 0,
    caregiver_unconfirmed_count: unconfirmedCount,
    caregiver_avg_delay: delays.length
      ? delays.reduce((total, delay) => total + delay, 0) / delays.length
      : 0,
  };
}

export const eventLabel: Record<string, string> = {
  claim: "Claimed",
  confirm: "Recorded as given",
  verify: "Needs verification",
  not_given: "Not given",
  request: "Handoff requested",
  accept: "Handoff accepted",
  reject: "Handoff declined",
  reconfirmed: "Recorded after verification",
  correction: "Correction added",
  reassigned: "Responsibility reassigned",
  schedule_cancelled: "Future dose cancelled",
};
export function DoseStatus({ d, data }: { d: DoseRow; data: Data }) {
  const { t } = useLanguage();
  const owner = data.members.find((m) => m.user_id === d.owner_id)?.name;
  const past = Date.parse(d.scheduled_at) < Date.parse(data.now);
  const [Icon, label] = d.cancelled
    ? [CalendarDays, "Cancelled by schedule change"]
    : d.outcome === "given"
      ? [CircleCheck, "Recorded as given"]
      : d.outcome === "not_given"
        ? [CircleMinus, "Not given"]
        : d.outcome === "verify"
          ? [CircleHelp, "Needs verification"]
          : d.handoff_to
            ? [ArrowRightLeft, "Handoff pending"]
            : d.owner_id
              ? [UserRound, "Claimed"]
              : past
                ? [Clock3, "Unclaimed"]
                : [CalendarDays, "Upcoming · Unclaimed"];
  return (
    <span className="dose-status" data-outcome={d.cancelled ? "cancelled" : d.outcome ?? "open"}>
      <Icon size={18} aria-hidden="true" />
      <span>
        {t(label)}
        {owner && " · " + owner}
        {!d.cancelled &&
          past &&
          !["given", "not_given"].includes(d.outcome ?? "") && (
            <small>{t("Overdue – Unconfirmed")}</small>
          )}
      </span>
    </span>
  );
}
export function PlatformDose({
  d,
  med,
  patient,
  data,
  group,
  user,
  act,
  ready,
  showInsights,
  review,
  close,
}: {
  d: DoseRow;
  med: Medication;
  patient: Patient;
  data: Data;
  group: Group;
  user: string;
  act: Act;
  ready: boolean;
  showInsights: boolean;
  review?: boolean;
  close: () => void;
}) {
  const { t, locale } = useLanguage();
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"" | "given" | "not_given" | "verify" | "request" | "correct">(review ? "given" : "");
  const [prediction, setPrediction] = useState<{
    prediction: 0 | 1;
    unconfirmed_probability: number;
  } | null>(null);
  const [predicting, setPredicting] = useState(false);
  const [predictionError, setPredictionError] = useState("");
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const mine = d.owner_id === user,
    open = !d.cancelled && (!d.outcome || d.outcome === "verify"),
    due = Date.parse(d.scheduled_at) <= Date.parse(data.now);
  const allowed = data.members.filter(
    (m) =>
      m.active &&
      m.user_id !== user &&
      (m.role === "admin" ||
        data.assignments.some(
          (a) => a.patient_id === patient.id && a.user_id === m.user_id,
        )),
  );
  const [error, setError] = useState("");
  const features = showInsights ? predictionFeatures(d, data) : null;
  const featurePayload: PredictionFeatures = features ?? {
    scheduled_hour: 12,
    day_of_week: 0,
    is_claimed: true,
    caregiver_completion_rate: 1,
    caregiver_unconfirmed_count: 0,
    caregiver_avg_delay: 0,
  };
  const featureKey = JSON.stringify(featurePayload);

  useEffect(() => {
    if (!ready || !showInsights) return;

    const controller = new AbortController();
    const startTimer = window.setTimeout(async () => {
      setPredicting(true);
      setPredictionError("");
      setPrediction(null);
      try {
        const response = await fetch("/api/ml/predict", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: featureKey,
          signal: controller.signal,
        });
        const result = await response.json();
        if (!response.ok) throw new Error("Prediction service is unavailable.");
        if (!controller.signal.aborted) setPrediction(result);
      } catch {
        if (!controller.signal.aborted)
          setPredictionError("Estimate unavailable. Check service configuration and try again.");
      } finally {
        if (!controller.signal.aborted) setPredicting(false);
      }
    }, 0);

    return () => {
      controller.abort();
      window.clearTimeout(startTimer);
    };
  }, [d.id, ready, featureKey, showInsights]);

  async function submit(op: string, x: Record<string, unknown> = {}) {
    const r = await act(op, patient.id, { id: d.id, ...x });
    if (r) {
      setMode("");
      setError("");
    } else
      setError(
        "Action unavailable. Check the refreshed status and connection.",
      );
  }
  return (
    <dialog
      ref={ref}
      className="dose-dialog dose-details-dialog"
      aria-labelledby="dose-heading"
      onCancel={close}
    >
      <header className="dialog-heading">
        <h2 id="dose-heading">
          {mode === "given" ? t("Check before recording") : t("Dose details")}
        </h2>
        <button aria-label={t("Close")} className="square" onClick={close}>
          <X aria-hidden="true" />
        </button>
      </header>
      <div className="dialog-body" tabIndex={0}>
        <dl className="dose-facts">
          <dt>{t("Patient")}</dt><dd className="review-patient"><PatientPortrait patient={patient} />{patient.name}</dd>
          <dt>{t("Medication")}</dt><dd>{med.name} {med.details.strength}</dd>
          <dt>{t("Prescribed dose per administration")}</dt><dd>{med.details.dosage}</dd>
          <dt>{t("Scheduled time")}</dt>
          <dd>
            {new Date(d.scheduled_at).toLocaleDateString(locale, {
              timeZone: group.timezone,
            })}{" "}
            {displayTime(d.scheduled_at, group.timezone, locale)} ({group.timezone})
          </dd>
          {med.details.instructions && (
            <>
              <dt>{t("Special instructions")}</dt>
              <dd>{med.details.instructions}</dd>
            </>
          )}
        </dl>
        <DoseStatus d={d} data={data} />
        {d.administered_at && (
          <p>
            {t("Administered")}{" "}
            {new Date(d.administered_at).toLocaleString(locale, {
              timeZone: group.timezone,
              hour12: true,
            })}{" "}
            · {timeZoneLabel(group.timezone, locale, d.administered_at)}
          </p>
        )}
        {d.recorded_at && (
          <p>
            {t("Submitted")}{" "}
            {displayTime(d.recorded_at, group.timezone, locale)}
          </p>
        )}
        {d.notes && <p>{d.notes}</p>}
        {showInsights && <section className="prediction-box" aria-live="polite">
          <div className="prediction-heading">
            <Activity size={18} aria-hidden="true" />
            <h3>{t("AI report insight")}</h3>
            <span className="prediction-source">
              {t(features ? "This dose" : "Sample estimate")}
            </span>
          </div>

          {predicting && (
            <div className="loading-status" role="status">
              <LoadingCapsule />
              <div>
                <strong>{t("Analyzing report")}</strong>
                <p>
                  {t(
                    "Using the recent caregiver activity available for this dose.",
                  )}
                </p>
              </div>
            </div>
          )}

          {prediction && (
            <>
              <div
                className={`prediction-result ${prediction.prediction === 1 ? "prediction-result-alert" : "prediction-result-clear"}`}
              >
                <div>
                  <span className="prediction-label">
                    {t("Estimated probability of remaining unconfirmed")}
                  </span>
                  <p className="prediction-status">
                    {t(
                      prediction.prediction === 1
                        ? "Attention suggested"
                        : "No immediate alert",
                    )}
                  </p>
                </div>
                <strong className="prediction-score">
                  {Math.round(prediction.unconfirmed_probability * 100)}%
                </strong>
              </div>

              <div className="prediction-insight">
                <strong>{t("What this means")}</strong>
                <p>
                  {t(
                    prediction.prediction === 1
                      ? "The AI found patterns associated with reports that remain unconfirmed. Check whether the caregiver confirmation was submitted."
                      : "The AI did not flag this report as likely to remain unconfirmed. It does not confirm that the medication was administered.",
                  )}
                </p>
              </div>

              <div className="prediction-action">
                <strong>{t("Suggested next step")}</strong>
                <p>
                  {t(
                    prediction.prediction === 1
                      ? "Review the dose status and contact the caregiver if confirmation is missing."
                      : "Continue with the normal medication verification process.",
                  )}
                </p>
              </div>
            </>
          )}

          {predictionError && (
            <p className="prediction-error" role="alert">
              {t(
                "The AI insight is unavailable right now. Confirm the dose status directly in BantayDose.",
              )}
            </p>
          )}
          <p className="prediction-disclaimer">
            {t(
              "Experimental aid based on synthetic training data. Not a medical decision.",
            )}
          </p>
        </section>}
        <fieldset disabled={!ready} className="action-stack">
          {!d.owner_id && open && (
            <button className="primary" onClick={() => submit("claim")}>
              <Hand size={18} aria-hidden="true" />{t("I’ll handle this")}
            </button>
          )}
          {d.handoff_to === user && (
            <>
              <button className="primary" onClick={() => submit("accept")}>
                {t("Accept handoff")}
              </button>
              <button onClick={() => submit("reject")}>
                {t("Decline handoff")}
              </button>
            </>
          )}
          {mine && open && !mode && (
            <>
              <button className="dose-choice" disabled={!due} onClick={() => setMode("given")}>
                <CircleCheck aria-hidden="true" size={20} />{t("Record as given")}
              </button>
              <button className="dose-choice" disabled={!due} onClick={() => setMode("not_given")}>
                <CircleMinus aria-hidden="true" size={20} />{t("Record not given")}
              </button>
              <button className="dose-choice" disabled={!due} onClick={() => setMode("verify")}>
                <CircleHelp aria-hidden="true" size={20} />{t("Unsure if it was given")}
              </button>
              {!d.outcome && !d.handoff_to && allowed.length > 0 && (
                <button className="dose-choice" onClick={() => setMode("request")}>
                  <ArrowRightLeft aria-hidden="true" size={20} />{t("Request handoff")}
                </button>
              )}
            </>
          )}
          {mine && open && mode && mode !== "correct" && (mode === "request" ? !d.handoff_to && !d.outcome : due) && (
            <Form
              label={{ request: "Send handoff request", given: "Confirm as given",
                not_given: "Confirm as not given", verify: "Save as needs verification" }[mode]}
              submit={async (f) => {
                const x: Record<string, unknown> = Object.fromEntries(f);
                if (mode === "given")
                  x.actual = new Date(String(f.get("actual"))).toISOString();
                await submit(mode, x);
              }}
            >
              {mode === "request" ? (
                <>
                  <p>{t("You’re still responsible for this dose until the other caregiver accepts.")}</p>
                  <label>
                    {t("Receiving caregiver")}
                    <select name="target" required>
                      {allowed.map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      value="yes"
                      name="not_administered"
                      required
                    />
                    {t("I confirm this dose has not been administered.")}
                  </label>
                </>
              ) : (
                <>
                  {mode === "given" && (
                    <label>
                      {t("When was it given? (Use your device’s time.)")}
                      <input
                        type="datetime-local"
                        required
                        name="actual"
                        defaultValue={new Date(
                          Date.parse(data.now) -
                            new Date(data.now).getTimezoneOffset() * 60000,
                        )
                          .toISOString()
                          .slice(0, 16)}
                      />
                    </label>
                  )}
                  <label>
                    {t("Notes (optional)")}
                    <textarea name="notes" />
                  </label>
                </>
              )}
            </Form>
          )}
          {group.role === "admin" && d.outcome && !mode && (
            <button onClick={() => setMode("correct")}>
              {t("Add record correction")}
            </button>
          )}
          {group.role === "admin" && mode === "correct" && (
            <Form
              label="Save correction"
              submit={async (f) =>
                submit("correct", {
                  ...Object.fromEntries(f),
                  actual: f.get("actual")
                    ? new Date(String(f.get("actual"))).toISOString()
                    : null,
                })
              }
            >
              <label>
                {t("Corrected outcome")}
                <select
                  name="corrected_outcome"
                  defaultValue={d.outcome ?? "verify"}
                >
                  <option value="given">{t("Recorded as given")}</option>
                  <option value="not_given">{t("Not given")}</option>
                  <option value="verify">{t("Needs verification")}</option>
                </select>
              </label>
              <label>
                {t("Actual administration time if given (device time)")}
                <input type="datetime-local" name="actual" />
              </label>
              <label>
                {t("Reason for correction")}
                <textarea name="notes" required />
              </label>
            </Form>
          )}
          {mode && <button onClick={() => setMode("")}>{t("Cancel")}</button>}
        </fieldset>
        {error && <p role="alert">{t(error)}</p>}
        {data.events.some((e) => e.dose_id === d.id) && <h3>{t("Dose history")}</h3>}
        {data.events
          .filter((e) => e.dose_id === d.id)
          .map((e) => (
            <p key={e.id}>
              {t(eventLabel[e.kind] ?? e.kind)} ·{" "}
              {data.members.find((m) => m.user_id === e.actor_id)?.name} ·{" "}
              {displayTime(e.occurred_at, group.timezone, locale)}{" "}
              {e.details.notes}
            </p>
          ))}
      </div>
    </dialog>
  );
}
