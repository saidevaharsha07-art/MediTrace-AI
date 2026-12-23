"""Pydantic schemas for structured Gemini outputs."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class Measurement(BaseModel):
    name: str
    value: str
    unit: str | None = None
    reference_range: str | None = None
    abnormal: bool | None = None


class TerminologyItem(BaseModel):
    term: str
    explanation: str


class TimelineItem(BaseModel):
    date: str
    type: str
    summary: str


class DocumentMetadata(BaseModel):
    patient_name: str | None = Field(default=None, description="Patient name if present")
    report_date: str | None = Field(default=None, description="Report date YYYY-MM-DD if present")
    report_type: str | None = Field(default=None, description="Type of report")
    measurements: list[Measurement] = Field(default_factory=list, description="Measurements with name, value, unit, reference range and abnormal flag")
    key_findings: list[str] = Field(default_factory=list)
    terminology: list[TerminologyItem] = Field(default_factory=list, description="Terms and their explanations")
    source_locations: list[str] = Field(default_factory=list, description="Where in document each finding appears")
    missing_information: list[str] = Field(default_factory=list)


class DocumentCategory(BaseModel):
    category: Literal[
        "Laboratory Report", "Prescription", "Imaging Report", "Discharge Summary",
        "Consultation Record", "Other Medical Document"
    ]
    confidence: float = Field(ge=0.0, le=1.0)
    rationale: str


class PatientSummary(BaseModel):
    overview: str
    timeline: list[TimelineItem] = Field(default_factory=list, description="Chronological items with date, type and summary")
    available_documents: list[str] = Field(default_factory=list)
    missing_information: list[str] = Field(default_factory=list)
    disclaimer: str


class ChatResponse(BaseModel):
    answer: str
    citations: list[str] = Field(default_factory=list)
    disclaimer: str


class AnalyticsExplanation(BaseModel):
    summary: str
    trends: list[str] = Field(default_factory=list)
    caveats: list[str] = Field(default_factory=list)


# ---------------- Healthcare Summary (longitudinal) ----------------

class PatientVoiceReportItem(BaseModel):
    report_id: int | None = None
    submitted_at: str | None = None
    language: str | None = None
    transcript_excerpt: str = ""
    structured_summary: str = ""
    review_status: str | None = None
    provenance: str = "Patient-reported — Not clinically verified"


class SourceRef(BaseModel):
    document_id: int | None = None
    record_id: int | None = None
    document_name: str | None = None
    field: str | None = None
    page: int | None = None
    quotation: str = ""
    visit_date: str | None = None
    verification_status: str | None = None
    evidence_type: str = "document"


class VisitItem(BaseModel):
    visit_date: str | None = None
    visit_time: str | None = None
    hospital_name: str | None = None
    hospital_location: str | None = None
    department: str | None = None
    treating_doctor: str | None = None
    reason_for_visit: str | None = None
    symptoms: list[str] = Field(default_factory=list)
    findings: list[str] = Field(default_factory=list)
    diagnosis: str | None = None
    investigations: list[str] = Field(default_factory=list)
    treatment: str | None = None
    procedures: list[str] = Field(default_factory=list)
    medications: list[str] = Field(default_factory=list)
    admission_date: str | None = None
    admission_time: str | None = None
    admission_reason: str | None = None
    ward: str | None = None
    clinical_observations: list[str] = Field(default_factory=list)
    discharge_date: str | None = None
    discharge_time: str | None = None
    discharge_condition: str | None = None
    discharge_instructions: list[str] = Field(default_factory=list)
    follow_up_appointment: str | None = None
    follow_up_investigations: list[str] = Field(default_factory=list)
    sources: list[SourceRef] = Field(default_factory=list)


class MedicationItem(BaseModel):
    name: str
    generic_name: str | None = None
    dosage: str | None = None
    frequency: str | None = None
    route: str | None = None
    start_date: str | None = None
    stop_date: str | None = None
    duration: str | None = None
    prescribing_hospital: str | None = None
    prescribing_doctor: str | None = None
    reason: str | None = None
    status: str = "unknown"
    sources: list[SourceRef] = Field(default_factory=list)


class MedicationOverview(BaseModel):
    current: list[MedicationItem] = Field(default_factory=list)
    historical: list[MedicationItem] = Field(default_factory=list)
    discontinued: list[MedicationItem] = Field(default_factory=list)
    changes: list[str] = Field(default_factory=list)
    conflicts: list[str] = Field(default_factory=list)


class PatientOverview(BaseModel):
    identity: str
    record_id: str
    total_visits: int = 0
    first_visit: str | None = None
    latest_visit: str | None = None
    conditions: list[str] = Field(default_factory=list)
    alerts: list[str] = Field(default_factory=list)


class MedicalHistory(BaseModel):
    past_diagnoses: list[str] = Field(default_factory=list)
    current_diagnoses: list[str] = Field(default_factory=list)
    chronic_conditions: list[str] = Field(default_factory=list)
    surgical_history: list[str] = Field(default_factory=list)
    hospitalizations: list[str] = Field(default_factory=list)
    family_history: list[str] = Field(default_factory=list)
    allergies: list[str] = Field(default_factory=list)


class InvestigationOverview(BaseModel):
    results: list[str] = Field(default_factory=list)
    trends: list[str] = Field(default_factory=list)
    missing: list[str] = Field(default_factory=list)
    imaging_findings: list[str] = Field(default_factory=list)
    procedures: list[str] = Field(default_factory=list)


class ClinicalSummarySections(BaseModel):
    patient_overview: str = ""
    medical_background: str = ""
    chronological_visits: str = ""
    major_diagnoses: str = ""
    medication_history: str = ""
    allergies: str = ""
    investigations_and_results: str = ""
    treatment_history: str = ""
    health_progression: str = ""
    outstanding_follow_ups: str = ""
    patient_reported_information: str = ""
    missing_information: str = ""
    conflicting_information: str = ""
    important_clinical_observations: str = ""


class HealthcareSummary(BaseModel):
    patient_overview: PatientOverview
    visit_timeline: list[VisitItem] = Field(default_factory=list)
    medical_history: MedicalHistory
    medications: MedicationOverview
    investigations: InvestigationOverview
    clinical_summary: ClinicalSummarySections
    patient_voice_reports: list[PatientVoiceReportItem] = Field(default_factory=list)
    sources: list[SourceRef] = Field(default_factory=list)
    missing_information: list[str] = Field(default_factory=list)
    conflicting_information: list[str] = Field(default_factory=list)
    generated_at: str | None = None
    source_document_ids: list[int] = Field(default_factory=list)
    disclaimer: str = "AI-generated content. Not medical advice. Requires clinician verification."