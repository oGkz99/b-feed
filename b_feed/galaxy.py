"""Persist personal galaxy layout independently of Miniflux content."""

import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, model_validator


class PlanetarySystem(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    name: str = Field(min_length=1, max_length=80)
    x: float = Field(ge=-1000, le=1000)
    y: float = Field(ge=-1000, le=1000)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    feedIds: list[Annotated[int, Field(gt=0)]] = Field(default_factory=list)
    orbitCount: int = Field(default=5, ge=2, le=10)
    constellation: str = Field(default="", max_length=80)
    categoryId: int | None = Field(default=None, gt=0)


class GalaxyLayout(BaseModel):
    revision: int = Field(default=0, ge=0)
    systems: list[PlanetarySystem] = Field(default_factory=list)

    @model_validator(mode="after")
    def unique_systems(self):
        if len({system.id for system in self.systems}) != len(self.systems):
            raise ValueError("惑星系のIDが重複しています")
        return self


def register_galaxy_routes(app: FastAPI, database: Path):
    def connect():
        database.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(database)
        connection.execute(
            "CREATE TABLE IF NOT EXISTS galaxy (id INTEGER PRIMARY KEY CHECK(id = 1),"
            " revision INTEGER NOT NULL, layout TEXT NOT NULL)"
        )
        return connection

    @app.get("/api/galaxy")
    def get_galaxy() -> GalaxyLayout:
        with closing(connect()) as connection:
            row = connection.execute("SELECT layout FROM galaxy WHERE id = 1").fetchone()
        return GalaxyLayout.model_validate_json(row[0]) if row else GalaxyLayout()

    @app.put("/api/galaxy")
    def save_galaxy(layout: GalaxyLayout) -> GalaxyLayout:
        updated = layout.model_copy(update={"revision": layout.revision + 1})
        with closing(connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT revision FROM galaxy WHERE id = 1").fetchone()
            if (row[0] if row else 0) != layout.revision:
                raise HTTPException(409, "別の画面で銀河が更新されました。再読み込みしてください")
            connection.execute(
                "INSERT INTO galaxy VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET"
                " revision = excluded.revision, layout = excluded.layout",
                (updated.revision, updated.model_dump_json()),
            )
        return updated

    return get_galaxy
