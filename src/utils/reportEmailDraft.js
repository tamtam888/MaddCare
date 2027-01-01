// Opening an external mail handler is not a secure clinical delivery channel.
// Never construct a mailto URL from clinical data, patient names, recipients,
// file paths or report contents. The clinician must use an approved workflow.
export function openReportEmailDraft(navigate = url => { window.location.href = url; }) {
  navigate("mailto:?subject=Document");
}
