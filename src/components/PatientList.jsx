import "./PatientList.css";
import { Clock, Pencil, Trash2, MapPin } from "lucide-react";
import { useLanguage } from "../i18n/LanguageContext";

function getInitials(firstName, lastName) {
  const first = (firstName || "").trim();
  const last = (lastName || "").trim();
  if (!first && !last) return "PT";
  const f = first ? first[0] : "";
  const l = last ? last[0] : "";
  return (f + l || "PT").toUpperCase();
}

function normalizeConditions(conditions) {
  if (!conditions) return [];
  if (Array.isArray(conditions)) return conditions;
  if (typeof conditions === "string") {
    return conditions
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
  }
  return [];
}

function getStatusClass(status) {
  if (!status) return "patient-status-pill patient-status-active";

  const s = String(status).toLowerCase().trim();

  if (s === "active") return "patient-status-pill patient-status-active";
  if (s === "stable") return "patient-status-pill patient-status-stable";
  if (s === "inactive") return "patient-status-pill patient-status-inactive";
  if (s === "disable" || s === "disabled") return "patient-status-pill patient-status-disabled";
  if (s === "not active" || s === "not-active" || s === "notactive") return "patient-status-pill patient-status-not-active";

  return "patient-status-pill";
}

function getGenderClass(g) {
  if (!g) return "patient-avatar-other";
  const s = String(g).toLowerCase();
  if (s === "female") return "patient-avatar-female";
  if (s === "male") return "patient-avatar-male";
  return "patient-avatar-other";
}

function getGenderNameClass(g) {
  if (!g) return "patient-name-other";
  const s = String(g).toLowerCase();
  if (s === "female") return "patient-name-female";
  if (s === "male") return "patient-name-male";
  return "patient-name-other";
}

function PatientList({ patients = [], onEditPatient, onDeletePatient, onViewPatient }) {
  const { t } = useLanguage();
  const canView = typeof onViewPatient === "function";
  const NameCell = canView ? "button" : "div";
  const statusKeys = {
    active: "statusActive", stable: "stable", inactive: "statusInactive",
    disabled: "disabled", disable: "disabled", "not active": "statusNotActive",
    "not-active": "statusNotActive", notactive: "statusNotActive",
  };

  return (
    <div className="patient-list-card">
      <div className="patient-list-header-row">
        <div className="patient-header-cell patient-header-name">{t('labelName')} / {t('idNumber')}</div>
        <div className="patient-header-cell">{t('status')}</div>
        <div className="patient-header-cell">{t('colConditions')}</div>
        <div className="patient-header-cell">{t('colLocation')}</div>
        <div className="patient-header-cell patient-header-actions">{t('colActions')}</div>
      </div>

      <div className="patient-list-body">
        {patients.map((p) => {
          const idValue = p.idNumber || p.id || "";
          const status = p.status || p.clinicalStatus || "Active";
          const city = p.city || p.location || "";
          const conditions = normalizeConditions(p.conditions);
          const key = idValue || `${p.firstName}-${p.lastName}`;

          return (
            <div
              className="patient-row"
              key={key}
              onClick={canView ? () => onViewPatient(p) : undefined}
            >
              <NameCell className="patient-cell patient-cell-name" {...(canView ? {
                type: "button",
                onClick: (e) => { e.stopPropagation(); onViewPatient(p); },
              } : {})}>
                <span aria-hidden="true" className={`patient-avatar ${getGenderClass(p.gender)}`}>
                  {getInitials(p.firstName, p.lastName)}
                </span>

                <span className="patient-name-block">
                  <span className={`patient-name ${getGenderNameClass(p.gender)}`}>{(p.firstName || "") + " " + (p.lastName || "")}</span>
                  <span className="patient-id">{t('idNumber')}: <bdi>{idValue}</bdi></span>
                </span>
              </NameCell>

              <div className="patient-cell">
                <span className={getStatusClass(status)}>{Object.hasOwn(statusKeys, String(status).toLowerCase().trim()) ? t(statusKeys[String(status).toLowerCase().trim()]) : status}</span>
              </div>

              <div className="patient-cell patient-cell-conditions">
                {conditions.length === 0 ? (
                  <span className="patient-conditions-empty">-</span>
                ) : (
                  conditions.map((c) => (
                    <span className="patient-condition-pill" key={c}>
                      {c}
                    </span>
                  ))
                )}
              </div>

              <div className="patient-cell patient-cell-location">
                {city ? (
                  <>
                    <span className="patient-location-icon">
                      <MapPin size={14} />
                    </span>
                    <span>{city}</span>
                  </>
                ) : (
                  <span className="patient-conditions-empty">-</span>
                )}
              </div>

              <div className="patient-cell patient-cell-actions">
                <div className="action-tooltip-wrapper">
                  <button
                    type="button"
                    className="patient-action-btn"
                    aria-label={t('viewHistory')}
                    disabled={typeof onViewPatient !== "function"}
                    onClick={
                      onViewPatient
                        ? (e) => {
                            e.stopPropagation();
                            onViewPatient(p);
                          }
                        : undefined
                    }
                  >
                    <Clock size={14} aria-hidden="true" />
                    <span className="patient-action-label">{t('viewHistory')}</span>
                  </button>
                  <span className="action-tooltip" aria-hidden="true">{t('viewHistory')}</span>
                </div>

                <div className="action-tooltip-wrapper">
                  <button
                    type="button"
                    className="patient-action-btn"
                    aria-label={t('edit')}
                    disabled={typeof onEditPatient !== "function"}
                    onClick={
                      onEditPatient
                        ? (e) => {
                            e.stopPropagation();
                            onEditPatient(p);
                          }
                        : undefined
                    }
                  >
                    <Pencil size={14} aria-hidden="true" />
                    <span className="patient-action-label">{t('edit')}</span>
                  </button>
                  <span className="action-tooltip" aria-hidden="true">{t('edit')}</span>
                </div>

                <div className="action-tooltip-wrapper">
                  <button
                    type="button"
                    className="patient-action-btn patient-action-danger"
                    aria-label={t('delete')}
                    disabled={typeof onDeletePatient !== "function"}
                    onClick={
                      onDeletePatient
                        ? (e) => {
                            e.stopPropagation();
                            if (window.confirm(`${t('patientDirectoryDeleteConfirm')}\n${[p.firstName, p.lastName].filter(Boolean).join(' ')} (${idValue})`)) {
                              onDeletePatient(p);
                            }
                          }
                        : undefined
                    }
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span className="patient-action-label">{t('delete')}</span>
                  </button>
                  <span className="action-tooltip" aria-hidden="true">{t('delete')}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default PatientList;
