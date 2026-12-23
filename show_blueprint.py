"""Validate the offline ShowBlueprint schema without installing Python packages."""
from copy import deepcopy
import json
import math
from pathlib import Path
import re

XR = Path(__file__).resolve().parent / "ar/xr"
SCHEMA = json.loads((XR / "show-blueprint.schema.json").read_bytes())
DEFAULTS = json.loads((XR / "show-defaults.json").read_bytes())
STAGES = DEFAULTS["stages"]
LIMITS = DEFAULTS["budget"]
IDENTIFIER = re.compile(SCHEMA["$defs"]["showId"]["pattern"])
ANCHOR = re.compile(SCHEMA["$defs"]["time"]["oneOf"][1]["pattern"])
CUES = ("awaken", "petal", "freeze", "release", "dissolve")
MAX_SHOW = 256 * 1024


def valid_id(value):
    return isinstance(value, str) and bool(IDENTIFIER.fullmatch(value))


def derive(ar, stage):
    spec = json.loads((ar / "content/stages" / stage / "show.json").read_bytes())
    programme = spec["programme"]
    template = deepcopy(DEFAULTS)
    entry = programme.get("entryMode", "statue-awaken")
    dawn = entry == "first-light"
    if dawn:
        template.update(template["firstLight"])
        for effect in template["effects"]:
            effect["enabled"] = False
    if "opening" in spec:
        template["opening"] = spec["opening"]
    template["interactions"].update(spec.get("interactions", {}))
    for effect in template["effects"]:
        if "motif" in effect:
            effect["motif"] = programme.get("motif", "default")
    timeline = spec["shortForm"]
    timeline.pop("firstDownbeatSec", None)
    bounds = [0, "petal", "release", "end"]
    timeline["acts"] = [
        dict(id=f"act-{i+1}", name=name, start=bounds[i], end=bounds[i+1])
        for i, name in enumerate(programme["acts"])
    ]
    return dict(
        schemaVersion=2, entryMode=entry, **({"opening": template["opening"]} if dawn else {}),
        actionCues=template['actionCues'], curves=template['curves'],
        id=stage, revision=0, title=programme["title"],
        subtitle=STAGES[stage]["subtitle"], description=STAGES[stage]["description"], notes="",
        meta=dict(baseStageId=stage, author="ai", tags=[]),
        stage=dict(id=stage, mode="vr", transition="blueprint", reducedMotion=False),
        atmosphere=dict(tint=programme["tint"], gold=programme["gold"], lightIntensity=1,
                        desktopOnly=dict(bloom=True, exposureBias=0)),
        timeline=timeline, cast=template["cast"], tables=[], props=[], widgets=spec.get("widgets", []), effects=template["effects"],
        audio=dict(source=dict(kind="stage", stageId=stage), volume=spec["audio"]["gain"],
                   offsetSec=0, fit="loop" if dawn else "trim", stingersEnabled=True),
        interactions=template["interactions"])


def _check(value, rule, pointer):
    def fail(message):
        raise ValueError(f"{pointer or '/'}: {message}")

    if rule is False:
        fail("field not allowed")
    if "$ref" in rule:
        return _check(value, SCHEMA["$defs"][rule["$ref"].split("/")[-1]], pointer)
    kind = {dict: "object", list: "array", bool: "boolean", str: "string", int: "number",
            float: "number", type(None): "null"}[type(value)]
    integer = kind == "number" and rule.get("type") == "integer" and value % 1 == 0
    if rule.get("type", kind) != kind and not integer:
        fail("expected " + rule["type"])
    if "const" in rule and (value != rule["const"] or kind == "boolean"):
        fail("unexpected value")
    if "enum" in rule and value not in rule["enum"]:
        fail("unknown option")
    if kind == "number" and (not math.isfinite(value) or value < rule.get("minimum", -math.inf)
                             or value > rule.get("maximum", math.inf)
                             or value <= rule.get("exclusiveMinimum", -math.inf)):
        fail("number outside allowed range")
    if kind == "string":
        if len(value) < rule.get("minLength", 0) or len(value) > rule.get("maxLength", math.inf):
            fail("invalid length")
        if "pattern" in rule:
            pattern = rule["pattern"]
            if not (re.fullmatch(pattern, value) if pattern.startswith("^") else re.search(pattern, value)):
                fail("invalid text or identifier")
    if kind == "array" and "items" in rule:
        if not rule.get("minItems", 0) <= len(value) <= rule.get("maxItems", math.inf):
            fail("invalid number of entries")
        for i, entry in enumerate(value):
            _check(entry, rule["items"], f"{pointer}/{i}")
    if kind == "object" and "properties" in rule:
        for key in rule.get("required", ()):
            if key not in value:
                raise ValueError(f"{pointer}/{key}: required")
        for key, entry in value.items():
            path = pointer + "/" + key.replace("~", "~0").replace("/", "~1")
            if key in rule["properties"]:
                _check(entry, rule["properties"][key], path)
            elif rule.get("additionalProperties") is False and not key.startswith("x-"):
                raise ValueError(f"{path}: unknown field")
    if "oneOf" in rule:
        matches = 0
        for option in rule["oneOf"]:
            try:
                _check(value, option, pointer)
                matches += 1
            except ValueError:
                pass
        if matches != 1:
            fail("expected one valid alternative")


def validate(show):
    _check(show, SCHEMA, "")
    timeline = show["timeline"]
    previous = 0
    times = {"start": 0, **{key: timeline[key + "AtSec"] for key in CUES}, "end": timeline["duration"]}
    for key in (*CUES, "end"):
        if times[key] - previous < .2 - 1e-9:
            raise ValueError(f"/timeline/{key}: cue spacing must be at least 0.2 seconds")
        previous = times[key]

    def seconds(value):
        if isinstance(value, str):
            key, offset = ANCHOR.fullmatch(value).groups()
            value = times[key] + float(offset or 0)
        if not math.isfinite(value):
            raise ValueError("invalid time")
        return min(max(value, 0), times["end"])

    ids, types = set(), set()
    tables = {row["id"] for row in show["tables"]}
    widgets = show.get("widgets", [])
    triangles = sum(DEFAULTS["widgetTriangles"][w["type"]] for w in widgets)
    if triangles > DEFAULTS["budget"]["widgetTriangles"] or len({w["type"] for w in widgets}) > DEFAULTS["budget"]["widgetDraws"]:
        raise ValueError("/widgets: more than 8 draws or 15,000 triangles")
    for group in ("cast", "tables", "props", "widgets", "effects", "timeline/acts"):
        items = timeline["acts"] if group == "timeline/acts" else show.get(group, [])
        for i, item in enumerate(items):
            path = f"/{group}/{i}"
            if item["id"] in ids:
                raise ValueError(path + "/id: duplicate id")
            ids.add(item["id"])
            if group == "cast":
                continue
            if seconds(item.get("appear", item.get("start"))) >= seconds(item.get("dissolve", item.get("end"))):
                raise ValueError(path + ": end must follow start")
            if group == "props" and item["tableId"] and item["tableId"] not in tables:
                raise ValueError(path + "/tableId: missing table")
            if group == "effects":
                if item["type"] in types:
                    raise ValueError(path + "/type: duplicate effect")
                types.add(item["type"])

    for name in ("particleDensity", "lightIntensity"):
        instants = []
        for i, key in enumerate(show.get("curves", {}).get(name, [])):
            path = f"/curves/{name}/{i}"
            if key["id"] in ids:
                raise ValueError(path + "/id: duplicate id")
            ids.add(key["id"])
            at = seconds(key["at"])
            if any(abs(at - t) < 1e-6 for t in instants):
                raise ValueError(path + "/at: duplicate keyframe time")
            instants.append(at)
    for i, cue in enumerate(show.get("actionCues", [])):
        if cue["id"] in ids:
            raise ValueError(f"/actionCues/{i}/id: duplicate id")
        ids.add(cue["id"])
