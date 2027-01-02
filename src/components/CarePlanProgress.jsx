import { useLanguage } from "../i18n/LanguageContext";
import { formatDateTimeDMY } from "../utils/dateFormat";
import { buildCarePlanProgress, GOAL_STATUS_KEYS } from "../utils/carePlanProgress";
import "./CarePlanProgress.css";

export default function CarePlanProgress({ draft, savedPlans }) {
  const { t, lang } = useLanguage();
  const he = lang === "he";
  const model = buildCarePlanProgress(draft, savedPlans);
  const statuses = { achieved: t("goalAchieved"), inProgress: t("goalInProgress"), planned: t("goalPlanned"),
    onHold: t("goalOnHold"), notAchieved: he ? "לא הושג" : "Not achieved", unspecified: he ? "לא צוין" : "Unspecified" };
  const summary = (data) => data && data.total > 0 ? (
    <ul className="care-progress-statuses">
      {GOAL_STATUS_KEYS.filter(key => data.counts[key] > 0).map(key => (
        <li key={key} data-goal-status={key}><span>{statuses[key]}</span><strong>{data.counts[key]}</strong></li>
      ))}
    </ul>
  ) : <p className="care-progress-muted">{data ? (he ? "לא נרשמו יעדים." : "No recorded goals.") : (he ? "אין נתוני יעדים מובנים." : "No structured goal data.")}</p>;

  if (!draft && model.timeline.length === 0) return null;
  return (
    <section className="care-progress" aria-label={he ? "מעקב יעדים מתועדים" : "Recorded goal tracking"}>
      <h3>{he ? "מעקב יעדים מתועדים" : "Recorded goal tracking"}</h3>
      {draft && <>
        <div className="care-progress-heading">{he ? "סטטוס בטיוטה הנוכחית" : "Current draft status"}</div>
        {summary(model.current)}
      </>}
      <p className="care-progress-muted">{he ? "הסטטוסים מבוססים על התיעוד הקיים, ולא על מדידה קלינית או הערכת AI." : "Statuses reflect recorded entries, not a clinical outcome measurement or an AI estimate."}</p>
      {model.comparison && <div className="care-progress-comparison">
        <div className="care-progress-heading">{he ? "השוואה לגרסה השמורה של אותה תוכנית" : "Compared with the saved copy of this plan"}</div>
        {model.comparison.matched === 0 ? <p>{he ? "אין יעדים בעלי מזהה משותף וחד-משמעי להשוואה." : "No unambiguously matching goal IDs to compare."}</p>
          : model.comparison.changes.length === 0 ? <p>{he ? "לא נמצא שינוי בסטטוסים של היעדים התואמים." : "No recorded status changes among matching goals."}</p>
          : <ul className="care-progress-changes">
              {model.comparison.changes.map(goal => <li key={goal.id}>
                <span>{goal.title || (he ? "יעד ללא כותרת" : "Untitled goal")}</span>
                <span>{statuses[goal.before]} → {statuses[goal.after]}</span>
              </li>)}
            </ul>}
      </div>}
      {model.timeline.length > 0 && <details className="care-progress-saved">
        <summary>{he ? "תוכניות שמורות" : "Saved plans"} ({model.timeline.length})</summary>
        <p className="care-progress-muted">{he ? "מוצגות עד 5 תוכניות מזוהות. שמירה חוזרת של אותה תוכנית אינה יוצרת גרסאות היסטוריות." : "Up to five identified plans are shown. Saving the same plan again does not create historical versions."}</p>
        <ul className="care-progress-plans">
          {model.timeline.slice(0, 5).map(plan => <li key={plan.id}>
            <div className="care-progress-plan-header">
              <strong>{plan.title || (he ? "תוכנית ללא כותרת" : "Untitled plan")}</strong>
              <span>{he ? "תאריך מתועד:" : "Recorded date:"} {plan.date ? <bdi dir="ltr">{formatDateTimeDMY(plan.date)}</bdi> : (he ? "לא ידוע" : "Unknown")}</span>
            </div>
            {summary(plan.summary)}
          </li>)}
        </ul>
      </details>}
    </section>
  );
}
