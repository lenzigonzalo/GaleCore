"""La ficha (WS-0118, contrato.md §2): todo lo que un agente encuentra y pide atención, con un estado que persiste.

La guarda el código en `<kb>/fichas/<id>.json` y se publica al espacio como parte de la pieza de su agente. Los
estados y quién los mueve están en `application/fichas.py`.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

ESTADOS = ("detectada", "evaluada", "requiere_decision", "en_seguimiento", "no_tocar", "pendiente_dato", "descartada")
Estado = Literal["detectada", "evaluada", "requiere_decision", "en_seguimiento", "no_tocar", "pendiente_dato",
                 "descartada"]
Quien = Literal["codigo", "modelo", "trader"]
ALTERNATIVAS_MAX = 2


class _Strict(BaseModel):
    model_config = {"extra": "forbid"}


class Cambio(_Strict):
    at: datetime
    de: Estado | None = None
    a: Estado
    quien: Quien
    por_que: str


class Alternativa(_Strict):
    titulo: str
    cambia: str                  # qué cambia: exposición, liquidez, costo si hay dato
    hay_que_creer: str           # qué tendría que ser cierto para que convenga
    invalida: str                # qué la invalida


class CarteraReview(_Strict):
    """Lo que devuelve la revisión del modelo (una corrida por ficha)."""

    estado: Literal["requiere_decision", "no_tocar", "pendiente_dato"]
    sabe: list[str] = Field(default_factory=list)
    no_mide: list[str] = Field(default_factory=list)
    alternativas: list[Alternativa] = Field(default_factory=list, max_length=ALTERNATIVAS_MAX)
    decision: str | None = None
    motivo_no_tocar: str | None = None
    falta: str | None = None
    vigilar: str | None = None

    @model_validator(mode="after")
    def _completo(self) -> CarteraReview:
        if self.estado == "no_tocar" and not (self.motivo_no_tocar or "").strip():
            raise ValueError("no_tocar sin motivo_no_tocar: «no tocar» es una conclusión con evidencia")
        if self.estado == "pendiente_dato" and not (self.falta or "").strip():
            raise ValueError("pendiente_dato sin falta: hay que decir qué falta para poder evaluar")
        return self


class Ficha(_Strict):
    id: str
    agente: str
    origen: Literal["diagnostico", "marca"]
    clave: str
    estado: Estado = "detectada"
    creada: datetime
    actualizada: datetime
    historial: list[Cambio] = Field(default_factory=list)
    disparo: dict | str                     # la marca que la disparó, o «diagnóstico inicial»
    sabe: list[str] = Field(default_factory=list)
    no_mide: list[str] = Field(default_factory=list)
    alternativas: list[Alternativa] = Field(default_factory=list, max_length=ALTERNATIVAS_MAX)
    decision: str | None = None
    motivo_no_tocar: str | None = None
    falta: str | None = None
    vigilar: str | None = None
    mandato_version: int | None = None
    costo_usd: float | None = None
    error: str | None = None
    intentos: int = 0                       # revisiones fallidas; con 2 no se reintenta sola
    decidida: dict | None = None            # lo que eligió el trader: {choice, texto, at}
    publicada: bool = False
    cobertura: dict | None = None           # interno: lo que había al evaluarla; con él el código ve si volvió el dato

    @field_validator("agente")
    @classmethod
    def _agente(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("agente vacío")
        return v
