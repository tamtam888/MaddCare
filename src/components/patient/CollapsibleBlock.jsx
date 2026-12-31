import { useId, useState } from "react";

export default function CollapsibleBlock({
  title,
  subtitle = "",
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  headerRef,
  children,
}) {
  const rid = useId();
  const panelId = `pd_panel_${String(rid).replace(/:/g, "")}`;
  const btnId = `pd_btn_${String(rid).replace(/:/g, "")}`;
  const [internalOpen, setInternalOpen] = useState(Boolean(defaultOpen));
  const controlled = typeof controlledOpen === "boolean";
  const open = controlled ? controlledOpen : internalOpen;
  const toggle = () => {
    if (controlled) onOpenChange?.(!open);
    else setInternalOpen(value => !value);
  };

  return (
    <div className="pd-card">
      <button
        id={btnId}
        ref={headerRef}
        type="button"
        className="pd-header-btn"
        onClick={toggle}
        aria-expanded={open ? "true" : "false"}
        aria-controls={panelId}
      >
        <span className="pd-header-left">
          <span className="pd-title">{title}</span>
          {subtitle ? <span className="pd-subtitle">{subtitle}</span> : null}
        </span>
        <span className={`pd-chevron ${open ? "open" : ""}`} aria-hidden="true">
          ▾
        </span>
      </button>

      <div
        id={panelId}
        role="region"
        aria-labelledby={btnId}
        className={`pd-panel ${open ? "open" : ""}`}
      >
        {children}
      </div>
    </div>
  );
}
