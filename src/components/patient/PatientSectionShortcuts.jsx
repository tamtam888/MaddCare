import { History, ClipboardList, FileText } from "lucide-react";
import { useLanguage } from "../../i18n/LanguageContext";

const sections = [
  { key: "history", label: "historyTitle", Icon: History },
  { key: "carePlan", label: "carePlanTitle", Icon: ClipboardList },
  { key: "reports", label: "reportsTitle", Icon: FileText },
];

export default function PatientSectionShortcuts({ onOpenSection }) {
  const { t } = useLanguage();
  return (
    <nav className="pd-section-shortcuts" aria-label={t("quickActions")}>
      {sections.map(section => {
        const Icon = section.Icon;
        return (
          <button type="button" key={section.key} onClick={() => onOpenSection(section.key)}>
            <Icon size={16} aria-hidden="true" />
            <span>{t(section.label)}</span>
          </button>
        );
      })}
    </nav>
  );
}
