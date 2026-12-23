"""CLI wrapper for voice AI features (dictation + patient Q&A)."""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from gemini.client import GeminiClient, MSG_NOT_CONFIGURED
from gemini.prompts import SYSTEM_GUARD
from pydantic import BaseModel, Field
from pydantic import BaseModel as PydanticBase
from typing import List, Optional


class VoiceClinicalNote(PydanticBase):
    presenting_complaints: List[str] = Field(default_factory=list)
    symptoms_and_duration: List[str] = Field(default_factory=list)
    relevant_medical_history: List[str] = Field(default_factory=list)
    examination_findings: List[str] = Field(default_factory=list)
    documented_diagnosis: List[str] = Field(default_factory=list)
    medication_information: List[str] = Field(default_factory=list)
    investigations: List[str] = Field(default_factory=list)
    treatment_documented: List[str] = Field(default_factory=list)
    follow_up_instructions: List[str] = Field(default_factory=list)
    original_transcript: str = ""


class VoiceAnswer(PydanticBase):
    answer: str
    sources: List[str] = Field(default_factory=list)
    missing_information: List[str] = Field(default_factory=list)
    disclaimer: str = "AI-generated. Not medical advice. Consult a clinician."


class PatientVoiceReport(PydanticBase):
    symptoms: List[str] = Field(default_factory=list)
    symptom_duration: List[str] = Field(default_factory=list)
    severity_as_described: List[str] = Field(default_factory=list)
    previous_hospital_visits: List[str] = Field(default_factory=list)
    previous_procedures: List[str] = Field(default_factory=list)
    current_medications_as_reported: List[str] = Field(default_factory=list)
    medication_experiences: List[str] = Field(default_factory=list)
    possible_side_effects: List[str] = Field(default_factory=list)
    allergies_as_reported: List[str] = Field(default_factory=list)
    follow_up_concerns: List[str] = Field(default_factory=list)
    additional_comments: List[str] = Field(default_factory=list)
    original_transcript: str = ""


def main():
    mode = os.environ.get("VOICE_MODE", "dictate")
    language = os.environ.get("VOICE_LANGUAGE", "en")
    transcript = os.environ.get("VOICE_TRANSCRIPT", "")
    question = os.environ.get("VOICE_QUESTION", "")
    patient_id = int(os.environ.get("PATIENT_ID", "0"))

    gemini = GeminiClient()
    if not gemini.available:
        print(json.dumps({"error": MSG_NOT_CONFIGURED}))
        return

    base_url = os.environ.get("MEDITRACE_BASE_URL", "http://127.0.0.1:8000")
    cookie = os.environ.get("MEDITRACE_COOKIE", "")
    csrf = os.environ.get("MEDITRACE_CSRF", "")

    # Bun client shim
    import urllib.request

    class BunClient:
        def __init__(self):
            self.base = base_url
            self.cookie = cookie
            self.csrf = csrf

        def get_json(self, path):
            req = urllib.request.Request(self.base + path)
            if self.cookie:
                req.add_header("Cookie", self.cookie)
            if self.csrf:
                req.add_header("X-CSRF-Token", self.csrf)
            with urllib.request.urlopen(req) as r:
                return json.loads(r.read().decode())

        def download(self, path):
            return b"", ""

    bun = BunClient()

    if mode == "dictate":
        from gemini.prompts import SYSTEM_GUARD
        prompt = (
            f"You are a clinical documentation assistant. Language: {language}.\\n"
            "Structure the following doctor dictation transcript into a clinical note.\\n"
            "Do not invent clinical details. Preserve the original transcript.\\n"
            "If information is missing, leave the list empty.\\n\\n"
            f"Transcript:\\n{transcript}\\n"
        )
        try:
            result = gemini.generate_structured(prompt, VoiceClinicalNote, system_instruction=SYSTEM_GUARD)
            data = result.model_dump() if hasattr(result, "model_dump") else dict(result)
            data["original_transcript"] = transcript
            print(json.dumps(data))
        except Exception as e:
            print(json.dumps({"error": type(e).__name__}))
    elif mode == "ask":
        from services.healthcare_summary import build_patient_context
        try:
            ctx = build_patient_context(bun, patient_id)
        except Exception:
            ctx = ""
        prompt = (
            f"You are a patient-facing medical record assistant. Language: {language}.\\n"
            "Answer the patient's question using ONLY the authorized records below.\\n"
            "Do not diagnose. Do not prescribe or change medications.\\n"
            "Distinguish historical from current medications. Identify missing or conflicting info.\\n"
            "Provide source references where possible. Escalate clinical questions requiring a doctor.\\n\\n"
            f"Question: {question}\\n\\n"
            f"Records:\\n{ctx}\\n"
        )
        try:
            ans = gemini.generate_structured(prompt, VoiceAnswer, system_instruction=SYSTEM_GUARD)
            data = ans.model_dump() if hasattr(ans, "model_dump") else dict(ans)
            print(json.dumps(data))
        except Exception as e:
            print(json.dumps({"error": type(e).__name__}))
    elif mode == "structure_report":
        from gemini.prompts import SYSTEM_GUARD
        prompt = (
            f"You are a patient-facing medical documentation assistant. Language: {language}.\n"
            "Structure the patient's health report into categories.\n"
            "Do not invent information. Use empty lists when information is missing.\n"
            "Preserve the original transcript.\n\n"
            f"Transcript:\n{transcript}\n"
        )
        try:
            result = gemini.generate_structured(prompt, PatientVoiceReport, system_instruction=SYSTEM_GUARD)
            data = result.model_dump() if hasattr(result, "model_dump") else dict(result)
            data["original_transcript"] = transcript
            print(json.dumps(data))
        except Exception as e:
            print(json.dumps({"error": type(e).__name__}))
    else:
        print(json.dumps({"error": "unknown mode"}))


if __name__ == "__main__":
    main()
