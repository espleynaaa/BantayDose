"use client";
import { useLanguage } from "./language";


import { useEffect, useRef, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { LoadingCapsule } from "./loading-capsule";
import { doseUnits, formatDose, quantityValue, readSavedDose, unitsForForm, type DoseUnit } from "../lib/dose-units";
import type { GamotProduct } from "../lib/gamot-catalog";
import { type Act, type Data, type DoseRow, type Medication, type Patient, displayScheduleTime, displayTime, localDay, offsetCalendarDay, timeZoneLabel } from "../lib/platform";
import { Form } from "./care-forms";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
type Lookup = { term: string; results: GamotProduct[]; reviewRequired?: number; error?: string };
type Frequency = "daily" | "weekdays" | "interval";

async function lookup<T>(
  params: Record<string, string>,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(
    "/api/medications/lookup?" + new URLSearchParams(params),
    { signal },
  );
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error || "Medication lookup is unavailable.");
  return data;
}

export function frequencyLabel(details: Medication["details"], t: ReturnType<typeof useLanguage>["t"]) {
  if (details.frequency === "weekdays")
    return (details.weekdays ?? []).map((day) => t(weekdays[day])).join(", ");
  const interval = Number(details.interval || 1);
  return interval === 1 ? t("Every day") : t("Every {n} days", { n: interval });
}

export function MedicationForm({
  patient,
  med,
  act,
  done,
  zone,
  workspace,
}: {
  patient: Patient;
  med?: Medication;
  act: Act;
  done: () => void;
  zone: string;
  workspace: Pick<Data, "now" | "doses" | "members">;
}) {
  const { t, locale } = useLanguage();
  const [step, setStep] = useState<"medication" | "schedule" | "review">("medication");
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const [manual, setManual] = useState(!!med && !med.details.gamot_catalog_id);
  const [query, setQuery] = useState("");
  const [searchResult, setSearchResult] = useState<Lookup>();
  const [retry, setRetry] = useState(0);
  const [drug, setDrug] = useState({
    catalogId: med?.details.gamot_catalog_id ?? "",
    name: med?.name ?? "",
    strength: med?.details.strength ?? "",
    form: med?.details.form ?? "",
  });
  const [verified, setVerified] = useState(false);
  const [frequency, setFrequency] = useState<Frequency>(
    med?.details.frequency ??
      (Number(med?.details.interval || 1) > 1 ? "interval" : "daily"),
  );
  const [times, setTimes] = useState(() =>
    (med?.details.times?.length ? med.details.times : [""]).map(
      (value, id) => ({ id, value }),
    ),
  );
  const timeId = useRef(times.length);
  const [start, setStart] = useState(
    () => med?.details.start || localDay(new Date().toISOString(), zone),
  );
  const [ongoing, setOngoing] = useState(!med?.details.end);
  const [end, setEnd] = useState(med?.details.end ?? "");
  const savedDose = med?.details.dosage ?? "";
  const [parsedDose] = useState(() => readSavedDose(savedDose, unitsForForm(drug.form)));
  const [quantity, setQuantity] = useState(parsedDose?.quantity ?? "");
  const [unitChoice, setUnitChoice] = useState(parsedDose?.unit ?? "");
  const [replaceSavedDose, setReplaceSavedDose] = useState(false);
  const [selectedDays, setSelectedDays] = useState(med?.details.weekdays ?? []);
  const [interval, setIntervalValue] = useState(String(med?.details.interval || 1));
  const [review, setReview] = useState<ReturnType<typeof scheduleFields>>();
  const today = localDay(workspace.now, zone);
  const tomorrow = offsetCalendarDay(today, 1);
  const [effectiveChoice, setEffectiveChoice] = useState("tomorrow");
  const [customEffective, setCustomEffective] = useState("");
  const [reason, setReason] = useState("");
  const [revision, setRevision] = useState<{ day: string; affected: DoseRow[]; kept: DoseRow[] }>();
  const effectiveDay = effectiveChoice === "today" ? today : effectiveChoice === "custom" ? customEffective : tomorrow;
  const startLocked = Boolean(med?.details.start && med.details.start <= today);
  const affectedClaims = revision?.affected.filter((d) => d.owner_id || d.handoff_to) ?? [];
  const pendingHandoffs = affectedClaims.some((d) => d.handoff_to);
  const needsReview = revision?.day === today || affectedClaims.length > 0;
  const editingReview = !!med && step === "review";
  const formatDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { timeZone: "UTC", dateStyle: "medium" });
  const allowedUnits = unitsForForm(drug.form);
  const selectedUnit = allowedUnits.find((unit) => unit === unitChoice) ??
    (allowedUnits.length === 1 ? allowedUnits[0] : "");
  const drugChanged = !!med &&
    (drug.name !== med.name || drug.form !== med.details.form || drug.strength !== med.details.strength);
  const keepSavedDose = !!savedDose && !parsedDose && !drugChanged && !replaceSavedDose;
  const requiresVerification = !med || !!drug.catalogId || drugChanged;
  const medicationReady = Boolean((manual || drug.catalogId) && (!requiresVerification || verified));
  const term = query.trim();
  const searching =
    !manual && !drug.catalogId && term.length >= 3 && searchResult?.term !== term;

  useEffect(() => {
    if (manual || drug.catalogId || term.length < 3) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { results, reviewRequired } = await lookup<{ results: GamotProduct[]; reviewRequired: number }>(
          { q: term },
          controller.signal,
        );
        if (!controller.signal.aborted) setSearchResult({ term, results, reviewRequired });
      } catch (error) {
        if (!controller.signal.aborted)
          setSearchResult({
            term,
            results: [],
            error:
              error instanceof Error ? error.message : "Lookup unavailable.",
          });
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, manual, drug.catalogId, retry]);
  function resetLookup(useManual: boolean) {
    setManual(useManual);
    setDrug({
      catalogId: "",
      name: useManual ? drug.name || query.trim() : "",
      strength: useManual ? drug.strength : "",
      form: useManual ? drug.form : "",
    });
    setVerified(false);
    setUnitChoice("");
  }
  function goTo(next: typeof step) {
    setStep(next);
    requestAnimationFrame(() => stepHeading.current?.focus());
  }
  function scheduleFields(form: FormData) {
    const schedule = times.map((time) => time.value);
    if (new Set(schedule).size !== schedule.length)
      throw new Error("Choose a different time for each administration.");
    if (frequency === "weekdays" && !selectedDays.length)
      throw new Error("Choose at least one weekday.");
    let prescribedDose = savedDose;
    if (!keepSavedDose) {
      const value = quantityValue(quantity);
      if (!Number.isFinite(value) || value <= 0)
        throw new Error("Enter a prescribed quantity greater than zero. Use a number or fraction.");
      if (!selectedUnit || !allowedUnits.includes(selectedUnit))
        throw new Error("Choose a unit that matches the pharmaceutical form.");
      prescribedDose = formatDose(quantity, selectedUnit);
    }
    return {
      id: med?.id,
      name: drug.name,
      strength: drug.strength,
      form: drug.form,
      dosage: prescribedDose,
      frequency,
      interval: frequency === "interval" ? Number(interval) : 1,
      weekdays: frequency === "weekdays" ? selectedDays : [],
      times: schedule.sort(),
      start,
      end: ongoing ? "" : end,
      instructions: String(form.get("instructions") ?? "").trim(),
      remind: form.get("remind") === "yes" ? "yes" : "no",
      ...(drug.catalogId
        ? { gamot_catalog_id: drug.catalogId, gamot_verified: verified ? "yes" : "no" }
        : med?.details.rxcui && drug.name === med.name &&
            drug.strength === med.details.strength && drug.form === med.details.form
          ? { rxcui: med.details.rxcui, rx_verified: "yes" }
          : {}),
    };
  }
  const steps = [
    ["medication", "Medication"],
    ["schedule", "Schedule"],
    ["review", "Review"],
  ] as const;
  const stepIndex = steps.findIndex(([key]) => key === step);
  return (
    <Form
      label={med ? editingReview ? "Confirm schedule update" : "Review changes" : step === "medication" ? "Continue to schedule" : step === "schedule" ? "Review medication and schedule" : "Confirm and save medication"}
      disabled={!medicationReady}
      back={editingReview ? { label: "Back to schedule edits", action: () => goTo("medication") } : !med && step !== "medication" ? {
        label: step === "schedule" ? "Back to medication details" : "Back to schedule",
        action: () => goTo(step === "schedule" ? "medication" : "schedule"),
      } : undefined}
      submit={async (form) => {
        if (med && !editingReview) {
          if (!reason.trim() || !effectiveDay || effectiveDay < today)
            throw new Error("Choose an effective date and enter a reason for the schedule change.");
          const fields = scheduleFields(form);
          if (fields.end && fields.end < offsetCalendarDay(effectiveDay, -1))
            throw new Error("The end date cannot be earlier than the day before the change.");
          const records = workspace.doses.filter((d) => d.medication_id === med.id && !d.cancelled);
          const affected = records.filter((d) => !d.outcome && Date.parse(d.scheduled_at) > Date.parse(workspace.now) &&
            localDay(d.scheduled_at, zone) >= effectiveDay);
          const affectedIds = new Set(affected.map((d) => d.id));
          const kept = records.filter((d) => !affectedIds.has(d.id)).slice(-4);
          setRevision({ day: effectiveDay, affected, kept });
          setReview(fields);
          goTo("review");
          return;
        }
        if (editingReview && review && revision) {
          if (revision.day < today || revision.day !== effectiveDay)
            throw new Error("The day changed. Go back and review the effective date again.");
          const reviewedClaims = affectedClaims.map((d) => [d.id, d.owner_id, d.handoff_to])
            .sort((a, b) => a[0]! < b[0]! ? -1 : 1);
          if (await act("medication", patient.id, {
            ...review, effective_on: revision.day, change_reason: reason.trim(),
            reviewed_claims: reviewedClaims, review_confirmed: form.get("review_confirmed"),
            cancel_handoffs: form.get("cancel_handoffs"),
          })) done();
          return;
        }
        if (!med && step === "medication") {
          if (medicationReady) goTo("schedule");
          return;
        }
        if (!med && step === "schedule") {
          setReview(scheduleFields(form));
          goTo("review");
          return;
        }
        if (medicationReady && review && await act("medication", patient.id, review)) done();
      }}
    >
      {!med && (
        <>
          <h2>{t("Add medication")}</h2>
          <ol className="med-stepper" aria-label={t("Medication setup progress")}>
            {steps.map(([key, label], index) => (
              <li key={key} aria-current={step === key ? "step" : undefined}>
                <span>{index + 1}</span> {t(label)}
              </li>
            ))}
          </ol>
          <h3 className="sr-only" ref={stepHeading} tabIndex={-1}>{t(steps[stepIndex][1])}</h3>
        </>
      )}
      <fieldset className="med-step" hidden={med ? editingReview : step !== "medication"} disabled={med ? editingReview : step !== "medication"} aria-label={t("Medication details")}>
      <p><strong>{t("Patient")}</strong> · {patient.name}</p>
      <p>{t("Follow the patient’s existing prescription.")}</p>
      {!manual && !drug.catalogId && (
        <div className="drug-search">
          <label htmlFor="medication-search">{t("Search medication")}</label>
          <div className="search-field">
            <Search size={19} aria-hidden="true" />
            <input
              id="medication-search"
              type="search"
              placeholder={t("Generic name, e.g., Amlodipine")}
              maxLength={80}
              value={query}
              autoComplete="off"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <p className="muted">
            {t("Search the PhilHealth GAMOT catalog by generic name.")}
          </p>
          {searching && (
            <p className="loading-status" role="status">
              <LoadingCapsule />
              {t("Searching PhilHealth GAMOT")}
            </p>
          )}
          {searchResult?.term === term && term.length >= 3 && (
            <>
              {searchResult.error ? (
                <p role="status">
                  {t(searchResult.error)}{" "}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setSearchResult(undefined);
                      setRetry((n) => n + 1);
                    }}
                  >
                    {t("Try again")}
                  </button>
                </p>
              ) : searchResult.results.length ? (
                <ul
                  aria-label={t("Medication search results")}
                  className="drug-results"
                >
                  {searchResult.results.map((item) => (
                    <li key={item.catalogId}>
                      <button
                        type="button"
                        onClick={() => {
                          setDrug(item);
                          setVerified(false);
                          setUnitChoice("");
                        }}
                      >
                        {item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : !searchResult.reviewRequired ? (
                <p role="status">
                  {t("No products found. Try another name or enter the medication manually.")}
                </p>
              ) : null}
              {!!searchResult.reviewRequired && (
                <p role="status">{t("Some matching entries need source review. Enter those products manually using the prescription and product label.")}</p>
              )}
            </>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => resetLookup(true)}
          >
            {t("Enter medication manually")}
          </button>
        </div>
      )}
      {(manual || drug.catalogId) && (
        <fieldset className="med-options">
          {med && <legend>{t("Medication details")}</legend>}
          {(["name", "strength", "form"] as const).map((key) => (
            <label key={key}>
              {
                t({
                  name: "Medication name",
                  strength: "Medication strength",
                  form: "Pharmaceutical form",
                }[key])
              }
              <input
                value={drug[key]}
                placeholder={
                  { name: undefined, strength: t("e.g., 500 mg"), form: t("e.g., Tablet") }[key]
                }
                required
                maxLength={250}
                onChange={(e) => {
                  setDrug({ ...drug, [key]: e.target.value });
                  setVerified(false);
                  if (key === "form") setUnitChoice("");
                }}
              />
            </label>
          ))}
          {requiresVerification && (
            <label className="check">
              <input
                type="checkbox"
                checked={verified}
                required
                onChange={(e) => setVerified(e.target.checked)}
              />
              {t("I verified the name, strength and form against the prescription.")}
            </label>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => resetLookup(false)}
          >
            {manual ? t("Search PhilHealth GAMOT instead") : t("Choose a different product")}
          </button>
          {!manual && (
            <button
              type="button"
              className="secondary"
              onClick={() => resetLookup(true)}
            >
              {t("Enter medication manually")}
            </button>
          )}
        </fieldset>
      )}
      </fieldset>
      <fieldset className="med-step" hidden={med ? editingReview : step !== "schedule"} disabled={med ? editingReview : step !== "schedule"} aria-label={t("Schedule")}>
      {!med && <p className="med-schedule-summary"><strong>{drug.name}</strong><span>{drug.strength} · {drug.form}</span></p>}
      <fieldset className="med-options">
        <legend>{t("Prescribed dose per administration")}</legend>
        {keepSavedDose ? (
          <div className="legacy-dose">
            <p><strong>{t("Previously recorded dose")}</strong> · {savedDose}</p>
            <button type="button" className="secondary" onClick={() => setReplaceSavedDose(true)}>{t("Update prescribed dose")}</button>
          </div>
        ) : (
          <div className="dose-quantity-row">
            <label>
              {t("Dose quantity")}
              <input name="quantity" required value={quantity} maxLength={24}
                placeholder={t("e.g., 1 or 1/2")}
                onChange={(event) => setQuantity(event.target.value)} />
            </label>
            <label>
              {t("Prescribed dose unit")}
              <select required name="dose_unit" value={selectedUnit}
                onChange={(event) => setUnitChoice(event.target.value as DoseUnit)}>
                {!selectedUnit && <option value="">{t("Choose a unit")}</option>}
                {allowedUnits.map((unit) => <option key={unit} value={unit}>{t(doseUnits[unit].label)}</option>)}
              </select>
            </label>
          </div>
        )}
      </fieldset>
      {!keepSavedDose && !allowedUnits.length && (
        <p className="muted">{t("No supported unit for this form. Check the pharmaceutical form on the prescription.")}</p>
      )}
      <fieldset className="med-options">
        <legend>{t("Frequency")}</legend>
        {(
          [
            ["daily", "Every day"],
            ["weekdays", "Specific days of the week"],
            ["interval", "Custom interval"],
          ] as const
        ).map(([value, label]) => (
          <label className="check" key={value}>
            <input
              type="radio"
              name="frequency"
              value={value}
              checked={frequency === value}
              onChange={() => setFrequency(value)}
            />
            {t(label)}
          </label>
        ))}
        {frequency === "weekdays" && (
          <div className="weekdays">
            {weekdays.map((day, i) => (
              <label className="check" key={day}>
                <input
                  type="checkbox"
                  name="weekday"
                  value={i}
                  checked={selectedDays.includes(i)}
                  onChange={(event) => setSelectedDays(event.target.checked ? [...selectedDays, i].sort() : selectedDays.filter((day) => day !== i))}
                />
                {t(day)}
              </label>
            ))}
          </div>
        )}
        {frequency === "interval" && (
          <label>
            {t("Repeat every (days)")}
            <input
              name="interval"
              type="number"
              min="1"
              max="365"
              required
              value={interval}
              onChange={(event) => setIntervalValue(event.target.value)}
            />
          </label>
        )}
      </fieldset>
      <fieldset className="med-options">
        <legend>{t("Scheduled times")}</legend>
        {times.map(({ id, value }, i) => (
          <div className="time-row" key={id}>
            <label>
              <span className="sr-only">{t("Administration time")} {i + 1}</span>
              <input
                type="time"
                required
                value={value}
                onChange={(e) => {
                  setTimes(
                    times.map((t) =>
                      t.id === id ? { ...t, value: e.target.value } : t,
                    ),
                  );
                }}
              />
            </label>
            {times.length > 1 && (
              <button
                type="button"
                className="square"
                aria-label={t("Remove time") + " " + (i + 1)}
                onClick={() => setTimes(times.filter((t) => t.id !== id))}
              >
                <X size={18} />
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          disabled={times.length >= 24}
          onClick={() =>
            setTimes([...times, { id: timeId.current++, value: "" }])
          }
        >
          <Plus size={18} /> {t("Add Time")}
        </button>
      </fieldset>
      <label>
        {t("Start date")}
        <input
          type="date"
          required
          readOnly={startLocked}
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
      </label>
      {startLocked && <p className="muted">{t("The start date is locked because this schedule has begun.")}</p>}
      <label className="check">
        <input
          type="checkbox"
          checked={ongoing}
          onChange={(e) => setOngoing(e.target.checked)}
        />
        {t("Ongoing Medication")}
      </label>
      {!ongoing && (
        <label>
          {t("End date")}
          <input
            type="date"
            min={start}
            required
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      )}
      <details className="med-extra">
        <summary>{t("Additional Options")}</summary>
        <label>
          {t("Special instructions")}
          <textarea
            name="instructions"
            defaultValue={med?.details.instructions}
            maxLength={1500}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            name="remind"
            value="yes"
            defaultChecked={med ? med.details.remind === "yes" : true}
          />
          {t("Upcoming and overdue reminders")}
        </label>
      </details>
      {med && (
        <fieldset className="med-options">
          <legend>{t("When should this change take effect?")}</legend>
          {[
            ["today", t("Today") + " · " + formatDay(today)],
            ["tomorrow", t("Tomorrow") + " · " + formatDay(tomorrow)],
            ["custom", t("Choose a future date")],
          ].map(([value, label]) => (
            <label className="check" key={value}>
              <input type="radio" name="effective_choice" checked={effectiveChoice === value}
                onChange={() => setEffectiveChoice(value)} />{label}
            </label>
          ))}
          {effectiveChoice === "custom" && (
            <label>{t("Effective date")}<input type="date" min={tomorrow} required value={customEffective}
              onChange={(event) => setCustomEffective(event.target.value)} /></label>
          )}
          <label>{t("Reason for change")}<textarea value={reason} required maxLength={1500}
            onChange={(event) => setReason(event.target.value)} /></label>
          <p className="muted">{t("Use updated instructions from the patient’s healthcare professional for changes to the prescribed schedule.")}</p>
        </fieldset>
      )}
      </fieldset>
      {med && editingReview && review && revision && (
        <>
          <h2 ref={stepHeading} tabIndex={-1}>{t("Update medication schedule")}</h2>
          <p>{patient.name} · {t("Effective date")} {formatDay(revision.day)} · {timeZoneLabel(zone, locale, workspace.now)}</p>
          <div className="schedule-comparison">
            {([[med.details, med.name, "Current schedule"], [review, review.name, "Updated schedule"]] as const)
              .map(([details, name, title]) => (
                <section key={title}>
                  <h3>{t(title)}</h3>
                  <p><strong>{name}</strong> · {details.strength} · {details.form}</p>
                  <p>{details.dosage} · {frequencyLabel(details, t)}</p>
                  <p>{details.times?.map((value) => displayScheduleTime(value, locale)).join(", ")}</p>
                  <p>{details.start && formatDay(details.start)} – {details.end ? formatDay(details.end) : t("Ongoing Medication")}</p>
                  <p>{details.instructions}</p>
                </section>
              ))}
          </div>
          <p><strong>{t("Reason for change")}</strong> · {reason.trim()}</p>
          <section className="revision-impact">
            <h3>{t("Dose records that will stay")}</h3>
            <p>{t("Recorded doses and doses needing verification stay on their original schedule.")}</p>
            {revision.kept.length > 0 && (
              <ul>{revision.kept.map((d) => (
                <li key={d.id}>{formatDay(localDay(d.scheduled_at, zone))} · {displayTime(d.scheduled_at, zone, locale)} · {t(
                  d.outcome === "given" ? "Recorded as given" : d.outcome === "not_given" ? "Not given" : d.outcome === "verify" ? "Needs verification" : Date.parse(d.scheduled_at) <= Date.parse(workspace.now) ? "Overdue – Unconfirmed" : "Original schedule",
                )}</li>
              ))}</ul>
            )}
          </section>
          <section className="revision-impact">
            <h3>{t("From the effective date")}</h3>
            <p>{t("Affected upcoming doses are cancelled in History. New doses follow the updated schedule.")}</p>
            {revision.affected.length > 0 && (
              <ul>{revision.affected.map((d) => (
                <li key={d.id}>
                  {formatDay(localDay(d.scheduled_at, zone))} · {displayTime(d.scheduled_at, zone, locale)} · {t(d.handoff_to ? "Handoff pending" : d.owner_id ? "Claimed" : "Unclaimed")}
                  {d.owner_id && <> · {workspace.members.find((m) => m.user_id === d.owner_id)?.name}</>}
                </li>
              ))}</ul>
            )}
            {affectedClaims.length > 0 && <p>{t("Responsible caregivers will be notified and can claim replacement doses.")}</p>}
          </section>
          {needsReview && (
            <label className="check"><input type="checkbox" name="review_confirmed" value="yes" required />{t(affectedClaims.length
              ? "I reviewed the affected claims with the responsible caregivers and confirmed the effective date."
              : "I reviewed affected doses and confirmed when this change should take effect.")}</label>
          )}
          {pendingHandoffs && (
            <label className="check"><input type="checkbox" name="cancel_handoffs" value="yes" required />{t("Cancel the affected handoff requests and notify the caregivers.")}</label>
          )}
        </>
      )}
      {!med && step === "review" && review && (
        <>
          <p>{t("Check these details against the prescription before saving.")}</p>
          <dl className="dose-facts med-review">
            <dt>{t("Patient")}</dt><dd>{patient.name}</dd>
            <dt>{t("Medication name")}</dt><dd>{review.name}</dd>
            <dt>{t("Medication strength")}</dt><dd>{review.strength}</dd>
            <dt>{t("Pharmaceutical form")}</dt><dd>{review.form}</dd>
            <dt>{t("Prescribed dose per administration")}</dt><dd>{review.dosage}</dd>
            <dt>{t("Frequency")}</dt><dd>{frequencyLabel(review, t)}</dd>
            <dt>{t("Scheduled times")}</dt>
            <dd>{review.times.map((time) => displayScheduleTime(time, locale)).join(", ")} · {timeZoneLabel(zone, locale, new Date().toISOString())}</dd>
            <dt>{t("Start date")}</dt><dd>{new Date(review.start).toLocaleDateString(locale, { timeZone: "UTC", dateStyle: "medium" })}</dd>
            <dt>{t("End date")}</dt><dd>{review.end ? new Date(review.end).toLocaleDateString(locale, { timeZone: "UTC", dateStyle: "medium" }) : t("Ongoing Medication")}</dd>
            <dt>{t("Reminders")}</dt><dd>{t(review.remind === "yes" ? "On" : "Off")}</dd>
            {review.instructions && <><dt>{t("Special instructions")}</dt><dd>{review.instructions}</dd></>}
          </dl>
        </>
      )}
    </Form>
  );
}
