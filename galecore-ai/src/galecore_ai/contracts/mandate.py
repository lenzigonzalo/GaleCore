"""El mandato del trader (WS-0118, contrato.md §1): un archivo, `mandato.yaml`, con campos que el código valida.

Lo que el trader dijo que quiere de su plata (topes, objetivos, lo que no se toca), cada campo con las palabras que
lo dieron. Todo es opcional: sin mandato las marcas de Cartera usan valores por defecto rotulados.
"""

from __future__ import annotations

import re
from datetime import date

from pydantic import BaseModel, Field, field_validator, model_validator

BROKERS = ("tastytrade", "ibkr", "iol")
TICKER_RE = re.compile(r"^[A-Z][A-Z0-9.]{0,9}$")
AVISOS_MAIL = ("ninguno", "decisiones", "todo")


class _Strict(BaseModel):
    model_config = {"extra": "forbid"}


class SubyacenteMax(_Strict):
    default: float | None = Field(default=None, ge=0, le=100)
    por_subyacente: dict[str, float] = Field(default_factory=dict)

    @field_validator("por_subyacente")
    @classmethod
    def _por(cls, v: dict[str, float]) -> dict[str, float]:
        for ticker, pct in v.items():
            if not TICKER_RE.fullmatch(ticker):
                raise ValueError(f"{ticker!r} no es un ticker (SPY, QQQ)")
            if not 0 <= pct <= 100:
                raise ValueError(f"{ticker}: {pct} fuera de 0 a 100")
        return v


class EfectivoQuieto(_Strict):
    pct: float | None = Field(default=None, ge=0, le=100)
    dias_habiles: int | None = Field(default=None, ge=0, le=365)


class Limites(_Strict):
    subyacente_max_pct: SubyacenteMax | None = None
    efectivo_quieto: EfectivoQuieto | None = None
    perdida_spy_menos_10_max_pct: float | None = Field(default=None, ge=0, le=100)


class Objetivo(_Strict):
    moneda: str
    para: str
    horizonte_meses: int | None = Field(default=None, ge=1, le=600)

    @field_validator("moneda")
    @classmethod
    def _moneda(cls, v: str) -> str:
        if v.upper() not in ("ARS", "USD"):
            raise ValueError("moneda es ARS o USD")
        return v.upper()


class NoTocar(_Strict):
    broker: str
    motivo: str

    @field_validator("broker")
    @classmethod
    def _broker(cls, v: str) -> str:
        if v.lower() not in BROKERS:
            raise ValueError(f"broker {v!r}: uno de {', '.join(BROKERS)}")
        return v.lower()


class Avisos(_Strict):
    ficha: str = "siempre"
    mail: str = "ninguno"

    @field_validator("mail")
    @classmethod
    def _mail(cls, v: str) -> str:
        if v not in AVISOS_MAIL:
            raise ValueError(f"mail es uno de {', '.join(AVISOS_MAIL)}")
        return v


class Texto(_Strict):
    campo: str
    texto: str
    fecha: date


class Mandate(_Strict):
    version: int = Field(default=0, ge=0)
    actualizado: date | None = None
    limites: Limites = Field(default_factory=Limites)
    objetivos: list[Objetivo] = Field(default_factory=list)
    no_tocar: list[NoTocar] = Field(default_factory=list)
    avisos: Avisos = Field(default_factory=Avisos)
    textos: list[Texto] = Field(default_factory=list)

    def campos(self) -> list[str]:
        """Rutas de los campos seteados; cada una debe tener su texto."""
        out: list[str] = []
        lim = self.limites
        if lim.subyacente_max_pct:
            if lim.subyacente_max_pct.default is not None:
                out.append("limites.subyacente_max_pct.default")
            out += [f"limites.subyacente_max_pct.por_subyacente.{t}" for t in lim.subyacente_max_pct.por_subyacente]
        if lim.efectivo_quieto:
            out += [f"limites.efectivo_quieto.{k}" for k in ("pct", "dias_habiles")
                    if getattr(lim.efectivo_quieto, k) is not None]
        if lim.perdida_spy_menos_10_max_pct is not None:
            out.append("limites.perdida_spy_menos_10_max_pct")
        if self.objetivos:
            out.append("objetivos")
        if self.no_tocar:
            out.append("no_tocar")
        return out

    @model_validator(mode="after")
    def _cada_campo_con_su_texto(self) -> Mandate:
        con_texto = {t.campo for t in self.textos}
        if falta := [c for c in self.campos() if c not in con_texto]:
            raise ValueError(f"{falta[0]}: falta el texto del trader que lo dio (--text)")
        return self
