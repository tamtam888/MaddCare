import { useCallback, useRef, useState } from "react";
import { trimId } from "../utils/fhirPatient.js";

export function usePatientState() {
  const [patients, setPatientsState] = useState([]);
  const latestPatients = useRef([]);
  const [editingPatient, setEditingPatient] = useState(null);
  const [selectedPatientIdNumber, setSelectedPatientIdNumber] = useState(null);

  // Resolve each update once, using the most recent snapshot even during batching.
  // React receives a value, never an updater with external side effects.
  const setPatients = useCallback((updater) => {
    const previous = latestPatients.current;
    const next = typeof updater === "function" ? updater(previous) : updater;
    if (!Array.isArray(next)) throw new TypeError("Patient state must be an array");
    latestPatients.current = next;
    setPatientsState(next);
    return next;
  }, []);

  const getPatients = useCallback(() => latestPatients.current, []);
  const findPatientById = useCallback((idNumber) => {
    const id = trimId(idNumber);
    return id ? latestPatients.current.find((p) => trimId(p.idNumber) === id) || null : null;
  }, []);

  const handleSelectPatient = useCallback((idNumber) => {
    setSelectedPatientIdNumber(trimId(idNumber) || null);
  }, []);

  const selectedPatient = selectedPatientIdNumber
    ? patients.find((p) => trimId(p.idNumber) === selectedPatientIdNumber) || null
    : null;

  return {
    patients, setPatients, getPatients, findPatientById,
    selectedPatient, selectedPatientIdNumber, setSelectedPatientIdNumber,
    handleSelectPatient, editingPatient, setEditingPatient,
  };
}
