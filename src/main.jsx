import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./App.css";
import { idbGet, KV_PATIENTS } from "./utils/patientLocalStorage.js";

const demoHosts = import.meta.env.DEMO_ALLOWED_HOSTS || [];
const root = document.getElementById("root");
const fixtureKey = "mc_isolated_demo_seed_v1";

async function seedDemo() {
  if (localStorage.getItem(fixtureKey) === "1") return;
  // Refuse to use an origin containing an existing patient store. No data deletion.
  if (localStorage.getItem("patients") !== null || localStorage.getItem("patients_backup") !== null || await idbGet(KV_PATIENTS) !== null) {
    throw new Error("Existing local records detected");
  }
  localStorage.setItem("patients", JSON.stringify([
    { idNumber: "demo-001", firstName: "Demo", lastName: "Alpha", therapistId: "demo-therapist", history: [], reports: [], carePlans: [] },
    { idNumber: "demo-002", firstName: "Demo", lastName: "Beta", therapistId: "demo-therapist", history: [], reports: [], carePlans: [] }
  ]));
  localStorage.setItem(fixtureKey, "1");
}

async function startDemo() {
try {
  if (!demoHosts.includes(window.location.hostname)) throw new Error("Demo host not allowed");
  await seedDemo();
  ReactDOM.createRoot(root).render(
    <>
      <div role="note" className="offline-demo-banner">
        OFFLINE DEMO | דמו מקומי בלבד - אין להזין פרטים אמיתיים או מידע רפואי
      </div>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </>
  );
} catch {
  root.textContent = "Demo unavailable on this origin. No existing records were changed.";
}
}

startDemo();
