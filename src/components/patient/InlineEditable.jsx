import { useState } from "react";

export default function InlineEditable({
  value,
  placeholder = "-",
  inputType = "text",
  className = "",
  onChange,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [original, setOriginal] = useState(value ?? "");

  const commit = () => {
    setEditing(false);
    const next = draft ?? "";
    // An untouched editor must not replace a newer value received in props.
    if (next !== original && next !== (value ?? "")) onChange?.(next);
  };

  if (!editing) {
    return (
      <button
        type="button"
        className={`editable-field ${className}`}
        onClick={() => {
          setOriginal(value ?? "");
          setDraft(value ?? "");
          setEditing(true);
        }}
      >
        {String(value ?? "").trim().length ? value : placeholder}
      </button>
    );
  }

  return (
    <input
      className={`inline-input ${className}`}
      type={inputType}
      value={draft}
      autoFocus
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
    />
  );
}
