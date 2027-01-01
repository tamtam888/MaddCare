import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { formatDateDMY, formatDateTimeDMY, parseFlexibleDate } from "../utils/dateFormat";
import { useLanguage } from "../i18n/LanguageContext";
import "./AttachReports.css";
import { redactClinicalPayload } from "../../server/aiPrivacy.js";
import { buildReportMetrics, metricNumber } from "../../server/reportMetrics.js";
import { fetchReviewedAi } from "../lib/aiRequest.js";
import { currentPilotIdentityEpoch } from "../lib/pilotSession.js";
import { createLocalReportPrintFrame } from "../utils/localReportPrint.js";

function AttachReports(props) {
  // A draft, local patient header and pending AI request belong to one patient.
  const scope = String(props.patientId ?? props.patient?.idNumber ?? props.patient?.id ?? "").trim();
  return <PatientScopedReports key={scope} {...props} />;
}

function PatientScopedReports({
  patient,
  patientId,
  selectedEntries,
  onClearSelected,
  onSaveReportEntry,
  totalHistoryCount,
}) {
  const { t, lang } = useLanguage();
  const he = lang === "he";
  const [exportError, setExportError] = useState("");
  const exportRevision = useRef(0);
  const exporting = useRef(false);
  const printFrame = useRef(null);
  const [aiError, setAiError] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [aiPreview, setAiPreview] = useState(null);
  const activeRequest = useRef(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeRequest.current?.abort();
    };
  }, []);

  const [patientHeader, setPatientHeader] = useState("");
  const [reportText, setReportText] = useState("");
  const [kpi, setKpi] = useState(null);
  const [reportReview, setReportReview] = useState(null);
  const [reportApproved, setReportApproved] = useState(false);
  const [pendingReport, setPendingReport] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const savingRef = useRef(false);

  const selected = Array.isArray(selectedEntries) ? selectedEntries : [];
  const selectedCount = selected.length;
  const selectionKey = JSON.stringify(selected.map(e => e?.id ?? null));
  const latestSelection = useRef(selectionKey);
  useLayoutEffect(() => { latestSelection.current = selectionKey; }, [selectionKey]);

  const safePatientName = useMemo(() => {
    const first = String(patient?.firstName || "").trim();
    const last = String(patient?.lastName || "").trim();
    const full = `${first} ${last}`.trim();
    return full || "Unknown patient";
  }, [patient?.firstName, patient?.lastName]);

  const canUseReport = Boolean(String(reportText || "").trim());

  const clearAll = () => {
    setExportError("");
    setPatientHeader("");
    setReportText("");
    setKpi(null);
    setReportReview(null);
    setReportApproved(false);
    setSaveMessage("");
    setAiError("");
    setAiPreview(null);
  };

  const clearReportOnly = () => {
    if (canUseReport && !window.confirm(he ? "לנקות את טיוטת הדוח? תוכן שלא נשמר יאבד." : "Clear the report draft? Unsaved content will be lost.")) return;
    setExportError("");
    setReportText("");
    setKpi(null);
    setReportReview(null);
    setReportApproved(false);
    setSaveMessage("");
    setAiError("");
    setAiPreview(null);
  };

  const formatDobDMY = (raw) => {
    const d = parseFlexibleDate(raw);
    if (!d) return "";
    return formatDateDMY(d);
  };

  const fillPatientDetailsLocal = () => {
    const lines = [];
    const id = String(patientId || "").trim();

    const dobRaw = patient?.dob ?? patient?.dateOfBirth ?? patient?.birthDate ?? patient?.birthDateTime ?? "";
    const dob = formatDobDMY(dobRaw);

    const phone = String(patient?.phone || "").trim();
    const email = String(patient?.email || "").trim();
    const address = String(patient?.address || "").trim();

    lines.push(`Patient Name: ${safePatientName || "______________________________"}`);
    lines.push(`Patient ID: ${id || "_______________________________"}`);
    lines.push(`DOB: ${dob || "_____________________________________"}`);
    if (phone) lines.push(`Phone: ${phone}`);
    if (email) lines.push(`Email: ${email}`);
    if (address) lines.push(`Address: ${address}`);
    lines.push("Therapist: ______________________________");
    lines.push("Reporting Period: ________________________");

    setPatientHeader(lines.join("\n"));
    setReportApproved(false);
  };

  const toDeidentifiedVisit = (entry, index) => {
    const type = String(entry?.type || "other").toLowerCase();
    // Exact calendar dates are not needed for the external report; visit order is retained.
    const date = "";
    const title = String(entry?.title || "").slice(0, 160);

    const raw = String(entry?.summary || "");
    const scrubbed = raw
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED]")
      .replace(/\b\d{7,}\b/g, "[REDACTED]")
      .slice(0, 2200);

    return {
      visitNo: index + 1,
      type,
      date,
      title,
      summary: scrubbed,
      hasAudio: Boolean(entry?.audioId || entry?.audioUrl || entry?.audioData),
    };
  };

  const extractCarePlanContext = (p) => {
    const cp = p?.carePlan ?? p?.careplan ?? p?.plan ?? p?.carePlanDraft ?? null;

    const goalsRaw = cp?.goals ?? cp?.therapyGoals ?? p?.therapyGoals ?? p?.goals ?? [];
    const exercisesRaw = cp?.exercises ?? cp?.items ?? p?.exercises ?? [];

    const goals = Array.isArray(goalsRaw)
      ? goalsRaw
          .map((g) => {
            if (!g) return null;
            const title = String(g?.title || g?.name || g?.goal || "").trim();
            const status = String(g?.status || g?.state || "").trim();
            const target = String(g?.target || g?.targetDate || "").trim();
            const notes = String(g?.notes || g?.description || "").trim();
            const cleaned = [title, status, target, notes].join(" ").trim();
            return cleaned ? { title, status, target, notes } : null;
          })
          .filter(Boolean)
          .slice(0, 30)
      : [];

    const exercises = Array.isArray(exercisesRaw)
      ? exercisesRaw
          .map((ex) => {
            if (!ex) return null;
            const name = String(ex?.name || ex?.title || ex?.exercise || "").trim();
            const instructions = String(ex?.instructions || ex?.description || "").trim();
            const dosage = String(ex?.dosage || ex?.frequency || ex?.reps || "").trim();
            const cleaned = [name, instructions, dosage].join(" ").trim();
            return cleaned ? { name, instructions, dosage } : null;
          })
          .filter(Boolean)
          .slice(0, 60)
      : [];

    const hasAny = goals.length > 0 || exercises.length > 0;
    return hasAny ? { goals, exercises } : null;
  };

  const outgoingPayload = redactClinicalPayload({
      visits: selected.map((e, i) => toDeidentifiedVisit(e, i)),
      carePlan: extractCarePlanContext(patient),
      totalHistoryCount: metricNumber(totalHistoryCount),
    }, { ...patient, patientId });
  // Include local visit identity as well as the exact redacted request body.
  // This context is never sent to the AI service.
  const reviewContext = JSON.stringify([selected.map(e => [e?.id ?? null, e?.date ?? null,
    e?.type ?? null, e?.title ?? null, e?.summary ?? null]), outgoingPayload]);
  const previewIsCurrent = aiPreview?.context === reviewContext;
  const [observedReviewContext, setObservedReviewContext] = useState(reviewContext);
  // A source change invalidates approval even if the therapist switches back
  // to the original selection. Preserve the draft for manual comparison.
  if (observedReviewContext !== reviewContext) {
    setObservedReviewContext(reviewContext);
    setReportApproved(false);
  }
  const sourceIsCurrent = reportReview?.context === reviewContext &&
    reportReview?.accountEpoch === currentPilotIdentityEpoch();
  const canFinalizeReport = canUseReport && !isGenerating && !pendingReport && !isSaving &&
    (!reportReview || (sourceIsCurrent && reportApproved));
  const canFinalizeNow = () => canFinalizeReport &&
    (!reportReview || reportReview.accountEpoch === currentPilotIdentityEpoch());
  const canSaveReport = !isSaving && (pendingReport
    ? pendingReport.epoch === currentPilotIdentityEpoch() : canFinalizeReport);
  // A previous export must not complete after content, source or approval changes.
  useLayoutEffect(() => {
    exportRevision.current += 1;
    return () => { printFrame.current?.dispose(); printFrame.current = null; };
  }, [reportText, patientHeader, reviewContext, reportApproved, canFinalizeReport]);

  useLayoutEffect(() => {
    return () => activeRequest.current?.abort();
  }, [reviewContext]);

  const handlePrepareAiReport = () => {
    if (selectedCount === 0 || isGenerating || pendingReport) return;
    setAiError("");
    setAiPreview({ context: reviewContext, payload: outgoingPayload });
  };

  const handleGenerateAiReport = async () => {
    if (selectedCount === 0 || !previewIsCurrent || activeRequest.current || pendingReport) return;
    if (canUseReport && !window.confirm(he ? "יצירת דוח חדש תחליף את הטיוטה הקיימת אם תצליח. להמשיך?" : "A successful new report will replace the existing draft. Continue?")) return;
    const outgoing = aiPreview.payload;
    const controller = new AbortController();
    const accountEpoch = currentPilotIdentityEpoch();
    activeRequest.current = controller;
    setAiPreview(null);

    setIsGenerating(true);
    setAiError("");

    try {
      const baseUrl = String(import.meta.env.VITE_AI_SERVER_URL || "").trim().replace(/\/$/, "");
      const res = await fetchReviewedAi(`${baseUrl}/api/ai/treatment-report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(outgoing),
        patientAccessId: String(patientId || patient?.idNumber || "").trim(),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error("AI request failed");
      }

      const data = await res.json().catch(() => ({}));
      const nextReportText = String(data?.reportText || data?.text || data?.markdown || "").trim();
      // Do not trust model-generated KPI values, including from older servers.
      const nextKpi = buildReportMetrics(outgoing);

      if (controller.signal.aborted || !mounted.current || currentPilotIdentityEpoch() !== accountEpoch) return;
      if (!nextReportText) throw new Error("Empty AI response");

      setReportText(nextReportText);
      setKpi(nextKpi);
      setReportReview({ context: reviewContext, payload: outgoing, accountEpoch });
      setReportApproved(false);
    } catch {
      if (mounted.current && !controller.signal.aborted) {
        setAiError(he ? "לא ניתן ליצור דוח AI כרגע. הטיוטה הקיימת נשמרה במסך." : "Could not generate an AI report. The existing draft remains in the editor.");
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        if (mounted.current) {
          setIsGenerating(false);
          if (controller.signal.aborted) setAiError(t('reportReviewChanged'));
        }
      }
    }
  };

  const wrapText = (text, font, fontSize, maxWidth) => {
    const paragraphs = String(text || "").split("\n");
    const lines = [];

    for (const p of paragraphs) {
      const trimmed = String(p || "").trimEnd();
      if (!trimmed.trim()) {
        lines.push("");
        continue;
      }

      const words = trimmed.split(/\s+/).filter(Boolean);
      let line = "";

      for (const w of words) {
        const test = line ? `${line} ${w}` : w;
        const wWidth = font.widthOfTextAtSize(test, fontSize);
        if (wWidth <= maxWidth) {
          line = test;
        } else {
          if (line) lines.push(line);
          line = w;
        }
      }

      if (line) lines.push(line);
    }

    return lines;
  };

  const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const kpiLines = (k) => {
    if (!k) return [];
    const lines = [];

    const rp = String(k.reportingPeriod || "").trim();
    if (rp) lines.push(`Reporting Period: ${rp}`);

    const ss = metricNumber(k.sessionsSelected);
    const st = metricNumber(k.sessionsTotal);
    if (ss !== null && st !== null) lines.push(`Selected records: ${ss} / ${st}`);
    else if (ss !== null) lines.push(`Selected records: ${ss}`);

    const g = k.goals && typeof k.goals === "object" ? k.goals : null;
    if (g) {
      const total = metricNumber(g.total);
      const achieved = metricNumber(g.achieved);
      const inProgress = metricNumber(g.inProgress);
      const notAchieved = metricNumber(g.notAchieved);

      if (total !== null) lines.push(`Care-plan goals included: ${total}`);
      if (achieved !== null || inProgress !== null || notAchieved !== null) {
        const parts = [];
        if (achieved !== null) parts.push(`Achieved: ${achieved}`);
        if (inProgress !== null) parts.push(`In progress: ${inProgress}`);
        if (notAchieved !== null) parts.push(`Not achieved: ${notAchieved}`);
        if (parts.length) lines.push(parts.join(" | "));
      }
      const otherStatuses = [];
      if (metricNumber(g.planned) !== null) otherStatuses.push(`Planned: ${g.planned}`);
      if (metricNumber(g.onHold) !== null) otherStatuses.push(`On hold: ${g.onHold}`);
      if (metricNumber(g.unspecified) !== null) otherStatuses.push(`Unspecified: ${g.unspecified}`);
      if (otherStatuses.length) lines.push(otherStatuses.join(" | "));
    }

    const fps = metricNumber(k.functionalProgressScore);
    if (fps !== null) lines.push(`Functional progress: ${fps} / 10`);

    const trend = String(k.overallTrend || "").trim();
    if (trend) lines.push(`Overall trend: ${trend}`);

    return lines;
  };

  function drawBarChart(page, opts) {
    const {
      x,
      y,
      width,
      height,
      value,
      max,
      labelLeft,
      labelRight,
      font,
      labelSize = 9,
      valueSize = 9,
    } = opts;

    const safeMax = Number.isFinite(Number(max)) && Number(max) > 0 ? Number(max) : 1;
    const safeVal = Number.isFinite(Number(value)) ? Math.max(0, Math.min(Number(value), safeMax)) : 0;
    const ratio = safeVal / safeMax;

    page.drawText(String(labelLeft || ""), { x, y: y + height + 4, size: labelSize, font });
    if (labelRight) {
      const t = String(labelRight);
      const tw = font.widthOfTextAtSize(t, labelSize);
      page.drawText(t, { x: x + width - tw, y: y + height + 4, size: labelSize, font });
    }

    page.drawRectangle({ x, y, width, height, borderWidth: 1 });
    page.drawRectangle({ x, y, width: Math.max(0, width * ratio), height });

    const valueText = `${safeVal} / ${safeMax}`;
    page.drawText(valueText, { x, y: y - 12, size: valueSize, font });
  }

  const handlePrintReport = () => {
    if (!canFinalizeNow()) return;
    setExportError("");
    printFrame.current?.dispose();
    printFrame.current = null;
    try {
      const frame = createLocalReportPrintFrame(document, {
        lang, date: formatDateTimeDMY(new Date()), header: patientHeader,
        metrics: kpiLines(kpi), report: reportText,
      });
      printFrame.current = frame;
      frame.print();
    } catch {
      printFrame.current?.dispose();
      printFrame.current = null;
      setExportError(he ? "לא ניתן לפתוח את אפשרות ההדפסה במכשיר זה. הטיוטה נשארה במסך." : "Printing could not be opened on this device. Your draft remains in the editor.");
    }
  };

  const handleDownloadPdf = async () => {
    if (!canFinalizeNow() || exporting.current) return;
    const revision = exportRevision.current;
    const epoch = currentPilotIdentityEpoch();
    exporting.current = true;
    setExportError("");
    try {
      await buildAndDownloadPdf(revision, epoch);
    } catch {
      if (mounted.current && epoch === currentPilotIdentityEpoch() && revision === exportRevision.current) {
        setExportError(he ? "לא ניתן להוריד PDF ישירות. נסו הדפסה / שמירה ל-PDF לתמיכה בעברית. הטיוטה נשארה במסך." : "Direct PDF export failed. Try Print / Save PDF for multilingual text. Your draft remains in the editor.");
      }
    } finally {
      exporting.current = false;
    }
  };

  const buildAndDownloadPdf = async (revision, exportEpoch) => {
    const content = String(reportText || "").trim();
    if (!content) return;

    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

    let page = pdfDoc.addPage();
    let { width, height } = page.getSize();

    const marginX = 52;
    const topY = height - 60;
    const bottomY = 72;
    const maxWidth = width - marginX * 2;

    const drawLine = (text, y, size) => {
      page.drawText(String(text || ""), { x: marginX, y, size, font, maxWidth });
      return y - (size + 6);
    };

    const ensureSpace = (y) => {
      if (y < bottomY) {
        page = pdfDoc.addPage();
        ({ width, height } = page.getSize());
        return height - 60;
      }
      return y;
    };

    let y = topY;

    y = drawLine("Treatment Report", y, 18);
    y = drawLine(`Generated: ${formatDateTimeDMY(new Date())}`, y, 10);
    y -= 8;

    const headerBlock = String(patientHeader || "").trim();
    const headerEffective = headerBlock
      ? headerBlock
      : [
          "Patient Name: ______________________________",
          "Patient ID: _________________________________",
          "DOB: _______________________________________",
          "Therapist: __________________________________",
          "Reporting Period: ___________________________",
        ].join("\n");

    y = ensureSpace(y);
    y = drawLine("Patient details (local / paste):", y, 11);

    for (const line of wrapText(headerEffective, font, 10, maxWidth)) {
      y = ensureSpace(y);
      if (line === "") y -= 16;
      else y = drawLine(line, y, 10);
    }

    y -= 10;

    const lines = kpiLines(kpi);
    if (lines.length) {
      y = ensureSpace(y);
      y = drawLine("Dashboard", y, 11);
      y -= 2;

      for (const line of lines) {
        y = ensureSpace(y);
        y = drawLine(line, y, 10);
      }

      const ss = metricNumber(kpi?.sessionsSelected);
      const st = metricNumber(kpi?.sessionsTotal);

      const fps = metricNumber(kpi?.functionalProgressScore);

      const chartWidth = Math.min(340, maxWidth);
      const chartHeight = 12;

      if (ss !== null && st !== null && st > 0) {
        y = ensureSpace(y);
        y -= 10;
        drawBarChart(page, {
          x: marginX,
          y: y - chartHeight,
          width: chartWidth,
          height: chartHeight,
          value: ss,
          max: st,
          labelLeft: "Records included",
          labelRight: "",
          font,
        });
        y -= 28;
      }

      if (fps !== null) {
        y = ensureSpace(y);
        y -= 10;
        drawBarChart(page, {
          x: marginX,
          y: y - chartHeight,
          width: chartWidth,
          height: chartHeight,
          value: fps,
          max: 10,
          labelLeft: "Functional progress",
          labelRight: "0–10",
          font,
        });
        y -= 28;
      }

      y -= 4;
    }

    y = ensureSpace(y);
    y = drawLine("Clinical report", y, 11);
    y -= 2;

    for (const line of wrapText(content, font, 10, maxWidth)) {
      y = ensureSpace(y);
      if (line === "") y -= 16;
      else y = drawLine(line, y, 10);
    }

    const bytes = await pdfDoc.save();
    if (!mounted.current || currentPilotIdentityEpoch() !== exportEpoch || exportRevision.current !== revision) return;
    const blob = new Blob([bytes], { type: "application/pdf" });
    downloadBlob(blob, "treatment-report.pdf");
  };

  const handleSendEmail = () => {
    if (!canFinalizeNow()) return;
    const subject = encodeURIComponent("Treatment Report");
    const bodyParts = [];

    bodyParts.push("PATIENT DETAILS (local / paste):");
    const headerText = String(patientHeader || "").trim();
    if (headerText) bodyParts.push(headerText);
    else {
      bodyParts.push("Patient Name: ______________________________");
      bodyParts.push("Patient ID: _________________________________");
      bodyParts.push("DOB: _______________________________________");
      bodyParts.push("Therapist: __________________________________");
      bodyParts.push("Reporting Period: ___________________________");
    }

    const lines = kpiLines(kpi);
    if (lines.length) {
      bodyParts.push("");
      bodyParts.push("DASHBOARD:");
      bodyParts.push(...lines);
    }

    bodyParts.push("");
    bodyParts.push("CLINICAL REPORT:");
    bodyParts.push("");
    const content = String(reportText || "").trim();
    if (content) bodyParts.push(content);

    if (!window.confirm(he ? "הדוח עשוי לכלול מידע רפואי מזהה. ייפתח יישום דואר חיצוני; בדקו את הנמען ואת אמצעי ההעברה לפני שליחה. להמשיך?" : "This report may contain identifiable medical information. An external email app will open; verify the recipient and sharing method before sending. Continue?")) return;
    const body = encodeURIComponent(bodyParts.join("\n"));
    window.location.href = `mailto:?subject=${subject}&body=${body}`;
  };

  const handleSaveToPatient = async () => {
    if (savingRef.current || typeof onSaveReportEntry !== "function") return;
    if (!pendingReport && !canFinalizeNow()) return;
    const epoch = currentPilotIdentityEpoch();
    if (pendingReport && pendingReport.epoch !== epoch) return;
    // Retry the exact approved entry, not a second report or edited draft.
    const submission = pendingReport || {
      epoch, selectionKey,
      entry: {
        id: crypto?.randomUUID?.() ?? `r_${Date.now()}_${Math.random().toString(16).slice(2)}`,
        type: "report",
        date: new Date().toISOString(),
        title: "Treatment report",
        summary: String(reportText || "").trim(),
        kpi: kpi && typeof kpi === "object" ? kpi : null,
        audioUrl: "",
        audioData: null,
        audioId: "",
      },
    };
    if (!submission.entry.summary) return;
    savingRef.current = true;
    setPendingReport(submission);
    setIsSaving(true);
    setSaveMessage("");
    try {
      const saved = await onSaveReportEntry(submission.entry);
      if (!mounted.current || currentPilotIdentityEpoch() !== epoch) return;
      if (saved !== true) {
        setSaveMessage(t('reportSaveFailed'));
        return;
      }
      setPendingReport(null);
      clearAll();
      // Do not clear a new selection made while the save was pending.
      if (latestSelection.current === submission.selectionKey) onClearSelected?.();
      setSaveMessage(t('reportSavedLocally'));
    } catch {
      if (mounted.current && currentPilotIdentityEpoch() === epoch) setSaveMessage(t('reportSaveFailed'));
    } finally {
      savingRef.current = false;
      if (mounted.current && currentPilotIdentityEpoch() === epoch) setIsSaving(false);
    }
  };

  return (
    <div className="reports-surface">
      <div className="reports-top">
        <div className="reports-top-left">
          <div className="reports-kicker">{t('reportInsertPatientDetails')}</div>
          <div className="reports-actions-row">
            <button type="button" className="reports-pill" onClick={fillPatientDetailsLocal} disabled={Boolean(pendingReport)}>
              {t('reportFillPatientDetails')}
            </button>
          </div>
        </div>
      </div>

      <textarea
        className="reports-textarea reports-textarea-patient"
        value={patientHeader}
        disabled={Boolean(pendingReport)}
        onChange={(e) => { setPatientHeader(e.target.value); setReportApproved(false); }}
        aria-label={t("reportInsertPatientDetails")}
        dir="auto"
        placeholder={he ? "שם המטופל / מזהה / תאריך לידה / מטפל / תקופת הדיווח" : "Patient name / ID / date of birth / therapist / reporting period"}
      />

      <div className="reports-divider" />

      <div className="reports-kicker">{t('reportGenerateAi')}</div>
      <p className="privacy-inline-notice">{t('aiPrivacyNotice')}</p>

      <button
        type="button"
        className="reports-pill"
        onClick={handlePrepareAiReport}
        disabled={selectedCount === 0 || isGenerating || previewIsCurrent || Boolean(pendingReport)}
        title={selectedCount === 0 ? t('reportSelectVisitsFirst') : t('reportGenerateFromSelected')}
      >
        {isGenerating ? t('reportGenerating') : t('reportGenerateWithCount').replace('{{count}}', selectedCount)}
      </button>

      {aiPreview && !previewIsCurrent && (
        <p role="status">{t('reportReviewChanged')}</p>
      )}
      {previewIsCurrent && (
        <div className="reports-actions-row">
          <label htmlFor="report-ai-privacy-preview">{t('aiOutgoingPreview')}</label>
          <textarea id="report-ai-privacy-preview" className="reports-textarea reports-json-preview" dir="ltr"
            readOnly value={JSON.stringify(aiPreview.payload, null, 2)} />
          <p>{t('aiOutgoingReview')}</p>
          <button type="button" className="reports-pill" onClick={handleGenerateAiReport}>{t('aiSendReviewed')}</button>
          <button type="button" className="reports-pill" onClick={() => setAiPreview(null)}>{t('aiCancelSend')}</button>
        </div>
      )}

      <div className={reportReview ? "reports-review-grid" : undefined}>
        {reportReview && (
          <div className="reports-review-source">
            <label htmlFor="report-ai-source">{t('reportAiSource')}</label>
            <textarea id="report-ai-source" className="reports-textarea reports-textarea-report reports-json-preview" dir="ltr"
              readOnly value={JSON.stringify(reportReview.payload, null, 2)} />
          </div>
        )}
        <div className="reports-review-draft">
          {reportReview && <label htmlFor="report-ai-draft">{t('reportAiDraft')}</label>}
          <textarea
            id="report-ai-draft"
            aria-label={reportReview ? t("reportAiDraft") : t("reportPlaceholder")}
            dir="auto"
            className="reports-textarea reports-textarea-report"
            value={reportText}
            disabled={isGenerating || Boolean(pendingReport)}
            onChange={(e) => { setReportText(e.target.value); setReportApproved(false); }}
            placeholder={t('reportPlaceholder')}
          />
        </div>
      </div>

      {reportReview && (
        <div className="reports-review-approval">
          <p>{t('reportAiReviewInstructions')}</p>
          {!sourceIsCurrent && <p role="status">{t('reportAiSourceStale')}</p>}
          <label>
            <input type="checkbox" checked={sourceIsCurrent && reportApproved}
              disabled={!sourceIsCurrent || !canUseReport || isGenerating || Boolean(pendingReport)}
              onChange={(e) => setReportApproved(e.target.checked)} />
            <span>{t('reportAiApprove')}</span>
          </label>
        </div>
      )}

      {saveMessage && <p role="status">{saveMessage}</p>}
      {exportError && <p role="alert" className="reports-error">{exportError}</p>}
      {aiError && <p role="alert" className="reports-error">{aiError}</p>}
      <div className="reports-actions-bottom">
        <button type="button" className="reports-pill" onClick={handleSaveToPatient} disabled={!canSaveReport}>
          {t(isSaving ? 'reportSaving' : pendingReport ? 'reportRetrySave' : 'reportSaveToPatient')}
        </button>
        <button type="button" className="reports-pill" onClick={handlePrintReport} disabled={!canFinalizeReport}>
          {he ? "הדפסה / שמירה ל-PDF" : "Print / Save PDF"}
        </button>
        <button type="button" className="reports-pill" onClick={handleDownloadPdf} disabled={!canFinalizeReport}>
          {t('reportDownloadPdf')}
        </button>
        <button type="button" className="reports-pill" onClick={handleSendEmail} disabled={!canFinalizeReport}>
          {t('reportSendEmail')}
        </button>
        <button
          type="button"
          className="reports-pill reports-pill-muted"
          onClick={clearReportOnly}
          disabled={!canUseReport || isGenerating || Boolean(pendingReport)}
        >
          {t('clear')}
        </button>
      </div>


    </div>
  );
}

export default AttachReports;
