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