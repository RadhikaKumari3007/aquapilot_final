"""
AquaPilot Gemini Decision Validator & Explainer (Secondary Review ONLY)
Strict Guardrails:
- Reads GEMINI_API_KEY strictly from backend environment variables (.env / os.environ).
- Runs ONLY AFTER the backend hydraulic and optimisation engines have selected strategies.
- Never selects or alters valves, never invents pressure/flow/leakage numbers,
  never overrides mandatory hydraulic constraints, and never marks an infeasible strategy feasible.
- Optional & non-blocking: Decision Arena operates normally when GEMINI_API_KEY is unset or unavailable.
"""

from __future__ import annotations

import json
import logging
import os
from typing import Any, Dict, List

import httpx

logger = logging.getLogger("aquapilot.gemini")

DEFAULT_GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash-lite")


def _gemini_endpoint_for(model_name: str) -> str:
    clean = model_name.replace("models/", "").strip()
    return f"https://generativelanguage.googleapis.com/v1beta/models/{clean}:generateContent"


def _deterministic_consistency_check(decision_payload: Dict[str, Any]) -> List[str]:
    """
    Authoritative backend cross-check verifying internal consistency of strategies
    before/alongside Gemini review.
    """
    warnings: List[str] = []
    strategies = decision_payload.get("strategies", [])
    rec_name = decision_payload.get("recommended_strategy")

    rec_strats = [s for s in strategies if s.get("is_recommended")]
    if len(rec_strats) > 1:
        warnings.append("Validation warning: More than one strategy is marked recommended.")
    if rec_strats and not rec_strats[0].get("feasibility"):
        warnings.append("Validation warning: A recommended strategy failed feasibility checks.")
    if rec_name and not any(s.get("strategy_name") == rec_name and s.get("feasibility") for s in strategies):
        warnings.append("Validation warning: Recommended strategy name does not match a feasible strategy.")

    for s in strategies:
        impacts = s.get("facility_impact") or []
        violated = [f for f in impacts if not f.get("compliant")]
        if violated and s.get("feasibility"):
            warnings.append(
                f"Validation warning: {s.get('strategy_name')} has {len(violated)} critical-facility constraint violation(s) yet was marked feasible."
            )
        if not s.get("simulation_succeeded") and s.get("feasibility"):
            warnings.append(
                f"Validation warning: {s.get('strategy_name')} simulation failed yet was marked feasible."
            )

    return warnings


def validate_decision_with_gemini(decision_summary: Dict[str, Any]) -> Dict[str, Any]:
    """
    Sends authoritative backend hydraulic & optimisation results to Gemini for secondary review
    and human-readable explanation ONLY. Never mutates the backend's valve selection or feasibility.
    """
    backend_warnings = _deterministic_consistency_check(decision_summary)
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    primary_model = (os.getenv("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip() or "gemini-2.5-flash-lite"

    if not api_key:
        return {
            "enabled": False,
            "provider": "Gemini API (Not Configured)",
            "model": primary_model,
            "status": "unavailable",
            "consistency_status": "VALIDATION_WARNING" if backend_warnings else "UNAVAILABLE",
            "is_ai_generated": True,
            "label": "AI Validation Unavailable — Set GEMINI_API_KEY in backend/.env to enable secondary AI review",
            "validation_warnings": backend_warnings,
            "executive_summary": None,
            "valve_selection_reasoning": None,
            "alternative_comparison": None,
            "tradeoff_analysis": None,
            "facility_protection_summary": None,
            "recommendation_text": None,
        }

    # Compact sanitized snapshot sent to Gemini (no raw internal objects or uncomputed guesses)
    prompt_context = {
        "network_name": decision_summary.get("network_name"),
        "evaluated_pipe": decision_summary.get("evaluated_pipe"),
        "simulation_hours": decision_summary.get("simulation_hours", 24.0),
        "has_feasible_solution": decision_summary.get("has_feasible_solution"),
        "recommended_strategy": decision_summary.get("recommended_strategy"),
        "strategies": [
            {
                "strategy_name": s.get("strategy_name"),
                "status_label": s.get("status_label"),
                "optimality_status": s.get("optimality_status"),
                "feasibility": s.get("feasibility"),
                "is_recommended": s.get("is_recommended"),
                "valves_closed": s.get("valves_closed"),
                "water_loss_rate_m3_h": s.get("water_loss_rate_m3_h"),
                "total_water_lost_m3": s.get("total_water_lost_m3"),
                "unserved_demand_m3": s.get("unserved_demand"),
                "affected_demand_nodes": s.get("affected_demand_nodes"),
                "protected_facilities_count": s.get("protected_facilities_count"),
                "affected_facilities_count": s.get("affected_facilities_count"),
                "min_critical_pressure_m": s.get("min_critical_pressure_m"),
                "violation_duration_hours": s.get("violation_duration_hours"),
                "overall_score": s.get("overall_score"),
                "rejection_reason": s.get("rejection_reason"),
                "facility_impact": [
                    {
                        "name": f.get("name"),
                        "node_id": f.get("node_id"),
                        "baseline_pressure_m": f.get("baseline_pressure_m"),
                        "post_burst_pressure_m": f.get("post_burst_pressure_m"),
                        "pressure_after_isolation_m": f.get("pressure_m"),
                        "min_required_pressure_m": f.get("required_pressure_m"),
                        "violation_hours": f.get("duration_below_required_hours"),
                        "compliant": f.get("compliant"),
                    }
                    for f in (s.get("facility_impact") or [])[:8]
                ],
            }
            for s in (decision_summary.get("strategies") or [])
        ],
        "deterministic_explanation": decision_summary.get("explanation"),
    }

    system_instruction = (
        "You are an engineering reviewer explaining pre-computed hydraulic simulation and valve optimisation results "
        "for a water distribution digital twin (AquaPilot). STRICT RULES:\n"
        "1. NEVER choose different valves, modify feasibility, or contradict mandatory critical-facility pressure rules.\n"
        "2. ONLY cite exact numbers, pipe IDs, valve IDs, node IDs, and statuses present in the supplied JSON.\n"
        "3. Never claim you ran hydraulic simulations yourself.\n"
        "4. Check if the deterministic explanation aligns with the numeric strategy results. Flag any apparent discrepancy in validation_warnings.\n"
        "5. Respond strictly in JSON with keys: consistency_status ('CONSISTENT' or 'VALIDATION_WARNING'), "
        "validation_warnings (array of strings), executive_summary, valve_selection_reasoning, "
        "alternative_comparison, tradeoff_analysis, facility_protection_summary, recommendation_text."
    )

    body = {
        "system_instruction": {"parts": [{"text": system_instruction}]},
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": (
                            "Review these authoritative WNTR/EPANET hydraulic optimisation results and return your JSON review:\n"
                            + json.dumps(prompt_context, ensure_ascii=False)
                        )
                    }
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.15,
            "responseMimeType": "application/json",
        },
    }

    candidate_models = list(
        dict.fromkeys(
            [
                primary_model,
                "gemini-2.5-flash-lite",
                "gemini-flash-latest",
                "gemini-3-flash-preview",
                "gemini-2.5-pro",
            ]
        )
    )

    try:
        resp = None
        used_model = primary_model
        last_error = ""
        for model_name in candidate_models:
            used_model = model_name
            r = httpx.post(
                _gemini_endpoint_for(model_name),
                params={"key": api_key},
                json=body,
                timeout=20.0,
            )
            if r.status_code == 200:
                resp = r
                break
            last_error = f"Gemini API HTTP {r.status_code} ({model_name}): {r.text[:160]}"
            if r.status_code not in (404, 429, 500, 502, 503, 504):
                raise RuntimeError(last_error)

        if resp is None:
            raise RuntimeError(last_error or "Gemini API model lookup failed")

        payload = resp.json()
        raw_text = (
            payload.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "")
            .strip()
        )
        if not raw_text:
            raise ValueError("Empty response from Gemini API.")

        parsed = json.loads(raw_text)
        ai_warnings = [str(w) for w in (parsed.get("validation_warnings") or []) if str(w).strip()]
        all_warnings = backend_warnings + [w for w in ai_warnings if w not in backend_warnings]
        cons_status = "VALIDATION_WARNING" if all_warnings else str(parsed.get("consistency_status") or "CONSISTENT")
        if cons_status not in ("CONSISTENT", "VALIDATION_WARNING"):
            cons_status = "CONSISTENT"

        return {
            "enabled": True,
            "provider": "Google Gemini API (Secondary Review)",
            "model": used_model,
            "status": "ok",
            "consistency_status": cons_status,
            "is_ai_generated": True,
            "label": f"AI-Generated Explanation ({used_model} Secondary Review — Backend Hydraulics Authoritative)",
            "validation_warnings": all_warnings,
            "executive_summary": parsed.get("executive_summary"),
            "valve_selection_reasoning": parsed.get("valve_selection_reasoning"),
            "alternative_comparison": parsed.get("alternative_comparison"),
            "tradeoff_analysis": parsed.get("tradeoff_analysis"),
            "facility_protection_summary": parsed.get("facility_protection_summary"),
            "recommendation_text": parsed.get("recommendation_text"),
        }
    except Exception as exc:
        logger.warning(f"Gemini secondary review unavailable: {exc}")
        return {
            "enabled": False,
            "provider": "Google Gemini API (Unavailable)",
            "model": primary_model,
            "status": "error",
            "consistency_status": "VALIDATION_WARNING" if backend_warnings else "UNAVAILABLE",
            "is_ai_generated": True,
            "label": f"AI Validation Unavailable ({type(exc).__name__}) — Deterministic Engine Authoritative",
            "error": str(exc)[:180],
            "validation_warnings": backend_warnings,
            "executive_summary": None,
            "valve_selection_reasoning": None,
            "alternative_comparison": None,
            "tradeoff_analysis": None,
            "facility_protection_summary": None,
            "recommendation_text": None,
        }
