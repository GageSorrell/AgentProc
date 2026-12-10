"""Runs inside Unreal Editor for the Yard procedure: lays out a yard of crates
and a lamp, as placements for the unreal.actors output."""

import json

import unreal

# AGENT_PROC holds the step's arguments, and the path of each of its file outputs.
unreal.log(f"AgentProc step {AGENT_PROC['step']} of {AGENT_PROC['procedure']['name']}")

placements = [
    {
        "label": f"Crate_{row}_{column}",
        "asset": "/Engine/BasicShapes/Cube.Cube",
        "transform": {"location": [column * 150, row * 150, 50], "rotation": [0, (row + column) * 15, 0]},
        "folder": "Crates",
    }
    for row in range(2)
    for column in range(3)
]
placements.append({
    "label": "Lamp",
    "class": "/Script/Engine.PointLight",
    "transform": {"location": [150, 75, 400]},
    "properties": {"Intensity": 8000},
})

with open(AGENT_PROC["outputs"]["file"], "w", encoding="utf-8") as file:
    json.dump({"actors": placements}, file, indent=4)

len(placements)
