// Mirror of show-blueprint.schema.json and show-defaults.json for browsers
// without ES module JSON import attributes (e.g. Chromium < 123 on PICO).
// Kept in lockstep by tools/tests/test-show-blueprint.mjs.
export const schema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "ShowBlueprint v1",
  "type": "object",
  "properties": {
    "schemaVersion": {
      "const": 1
    },
    "id": {
      "$ref": "#/$defs/showId"
    },
    "revision": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740990
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 120,
      "pattern": "\\S"
    },
    "subtitle": {
      "type": "string",
      "minLength": 0,
      "maxLength": 160
    },
    "description": {
      "type": "string",
      "minLength": 0,
      "maxLength": 2000
    },
    "notes": {
      "type": "string",
      "minLength": 0,
      "maxLength": 8000
    },
    "meta": {
      "$ref": "#/$defs/meta"
    },
    "stage": {
      "$ref": "#/$defs/stage"
    },
    "atmosphere": {
      "$ref": "#/$defs/atmosphere"
    },
    "timeline": {
      "$ref": "#/$defs/timeline"
    },
    "cast": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/actor"
      },
      "minItems": 1,
      "maxItems": 1
    },
    "tables": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/table"
      },
      "minItems": 0,
      "maxItems": 24
    },
    "props": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/prop"
      },
      "minItems": 0,
      "maxItems": 128
    },
    "effects": {
      "type": "array",
      "items": {
        "$ref": "#/$defs/effect"
      },
      "minItems": 0,
      "maxItems": 8
    },
    "audio": {
      "$ref": "#/$defs/audio"
    },
    "interactions": {
      "$ref": "#/$defs/interactions"
    }
  },
  "required": [
    "schemaVersion",
    "id",
    "revision",
    "title",
    "stage",
    "atmosphere",
    "timeline",
    "cast",
    "tables",
    "props",
    "effects",
    "audio",
    "interactions"
  ],
  "patternProperties": {
    "^x-": {}
  },
  "additionalProperties": false,
  "$defs": {
    "showId": {
      "type": "string",
      "pattern": "^(?!(?:index|default|presets|new|builtin|con|prn|aux|nul|com[1-9]|lpt[1-9])$)[a-z0-9][a-z0-9-]{0,63}$"
    },
    "elementId": {
      "type": "string",
      "pattern": "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$"
    },
    "assetId": {
      "type": "string",
      "pattern": "^[a-z0-9][a-z0-9_-]{0,63}$"
    },
    "stageId": {
      "enum": [
        "celestial-pavilion",
        "prism-nova",
        "abyssal-aurora",
        "cyber-observatory"
      ]
    },
    "position": {
      "type": "array",
      "items": {
        "type": "number",
        "minimum": -100,
        "maximum": 100
      },
      "minItems": 3,
      "maxItems": 3
    },
    "color": {
      "type": "array",
      "items": {
        "type": "number",
        "minimum": 0,
        "maximum": 2
      },
      "minItems": 3,
      "maxItems": 3
    },
    "time": {
      "oneOf": [
        {
          "type": "number"
        },
        {
          "type": "string",
          "pattern": "^(start|awaken|petal|freeze|release|dissolve|end)([+-][0-9]+(?:\\.[0-9]+)?)?$"
        }
      ]
    },
    "localSource": {
      "type": "object",
      "properties": {
        "kind": {
          "const": "local-media"
        },
        "mediaId": {
          "$ref": "#/$defs/showId"
        }
      },
      "required": [
        "kind",
        "mediaId"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "meta": {
      "type": "object",
      "properties": {
        "baseStageId": {
          "$ref": "#/$defs/stageId"
        },
        "author": {
          "enum": [
            "ai",
            "human"
          ]
        },
        "updatedAt": {
          "type": "string",
          "minLength": 0,
          "maxLength": 48
        },
        "tags": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 0,
            "maxLength": 80
          },
          "minItems": 0,
          "maxItems": 32
        }
      },
      "required": [],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "stage": {
      "type": "object",
      "properties": {
        "id": {
          "$ref": "#/$defs/stageId"
        },
        "mode": {
          "const": "vr"
        },
        "transition": {
          "enum": [
            "blueprint",
            "instant"
          ]
        },
        "reducedMotion": {
          "type": "boolean"
        }
      },
      "required": [
        "id",
        "mode",
        "transition",
        "reducedMotion"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "atmosphere": {
      "type": "object",
      "properties": {
        "tint": {
          "$ref": "#/$defs/color"
        },
        "gold": {
          "$ref": "#/$defs/color"
        },
        "lightIntensity": {
          "type": "number",
          "minimum": 0,
          "maximum": 3
        },
        "desktopOnly": {
          "type": "object",
          "properties": {
            "bloom": {
              "type": "boolean"
            },
            "exposureBias": {
              "type": "number",
              "minimum": -3,
              "maximum": 3
            }
          },
          "required": [
            "bloom",
            "exposureBias"
          ],
          "patternProperties": {
            "^x-": {}
          },
          "additionalProperties": false
        }
      },
      "required": [
        "tint",
        "gold",
        "lightIntensity",
        "desktopOnly"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "act": {
      "type": "object",
      "properties": {
        "id": {
          "$ref": "#/$defs/elementId"
        },
        "name": {
          "type": "string",
          "minLength": 0,
          "maxLength": 120
        },
        "start": {
          "$ref": "#/$defs/time"
        },
        "end": {
          "$ref": "#/$defs/time"
        },
        "locked": {
          "type": "boolean"
        },
        "by": {
          "enum": [
            "ai",
            "human"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 0,
          "maxLength": 2000
        }
      },
      "required": [
        "id",
        "name",
        "start",
        "end"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "timeline": {
      "type": "object",
      "properties": {
        "duration": {
          "type": "number",
          "minimum": 5,
          "maximum": 180
        },
        "bpm": {
          "type": "number",
          "minimum": 40,
          "maximum": 220
        },
        "clipPeriod": {
          "type": "number",
          "exclusiveMinimum": 0
        },
        "openingDuration": {
          "type": "number",
          "exclusiveMinimum": 0
        },
        "awakenAtSec": {
          "type": "number",
          "minimum": 0,
          "maximum": 180
        },
        "petalAtSec": {
          "type": "number",
          "minimum": 0,
          "maximum": 180
        },
        "freezeAtSec": {
          "type": "number",
          "minimum": 0,
          "maximum": 180
        },
        "releaseAtSec": {
          "type": "number",
          "minimum": 0,
          "maximum": 180
        },
        "dissolveAtSec": {
          "type": "number",
          "minimum": 0,
          "maximum": 180
        },
        "acts": {
          "type": "array",
          "items": {
            "$ref": "#/$defs/act"
          },
          "minItems": 0,
          "maxItems": 128
        }
      },
      "required": [
        "duration",
        "bpm",
        "clipPeriod",
        "openingDuration",
        "awakenAtSec",
        "petalAtSec",
        "freezeAtSec",
        "releaseAtSec",
        "dissolveAtSec",
        "acts"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "actor": {
      "type": "object",
      "properties": {
        "id": {
          "$ref": "#/$defs/elementId"
        },
        "role": {
          "const": "primary"
        },
        "name": {
          "type": "string",
          "minLength": 0,
          "maxLength": 120
        },
        "source": {
          "oneOf": [
            {
              "type": "object",
              "properties": {
                "kind": {
                  "const": "catalog"
                },
                "assetId": {
                  "$ref": "#/$defs/assetId"
                }
              },
              "required": [
                "kind",
                "assetId"
              ],
              "patternProperties": {
                "^x-": {}
              },
              "additionalProperties": false
            },
            {
              "$ref": "#/$defs/localSource"
            }
          ]
        },
        "position": {
          "$ref": "#/$defs/position"
        },
        "yaw": {
          "type": "number"
        },
        "height": {
          "type": "number",
          "minimum": 0.1,
          "maximum": 6
        },
        "grounded": {
          "type": "boolean"
        },
        "locked": {
          "type": "boolean"
        },
        "by": {
          "enum": [
            "ai",
            "human"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 0,
          "maxLength": 2000
        }
      },
      "required": [
        "id",
        "role",
        "source",
        "position",
        "yaw",
        "height",
        "grounded"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "table": {
      "type": "object",
      "properties": {
        "id": {
          "$ref": "#/$defs/elementId"
        },
        "name": {
          "type": "string",
          "minLength": 0,
          "maxLength": 120
        },
        "position": {
          "$ref": "#/$defs/position"
        },
        "yaw": {
          "type": "number"
        },
        "appear": {
          "$ref": "#/$defs/time"
        },
        "dissolve": {
          "$ref": "#/$defs/time"
        },
        "locked": {
          "type": "boolean"
        },
        "by": {
          "enum": [
            "ai",
            "human"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 0,
          "maxLength": 2000
        }
      },
      "required": [
        "id",
        "position",
        "yaw",
        "appear",
        "dissolve"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "prop": {
      "type": "object",
      "properties": {
        "id": {
          "$ref": "#/$defs/elementId"
        },
        "name": {
          "type": "string",
          "minLength": 0,
          "maxLength": 120
        },
        "assetId": {
          "$ref": "#/$defs/assetId"
        },
        "behavior": {
          "enum": [
            "decor",
            "grabbable"
          ]
        },
        "scale": {
          "type": "number",
          "minimum": 0.1,
          "maximum": 5
        },
        "decorMotion": {
          "type": "object",
          "properties": {
            "floatAmp": {
              "type": "number",
              "minimum": 0,
              "maximum": 1
            },
            "spinSpeed": {
              "type": "number",
              "minimum": -8,
              "maximum": 8
            },
            "desktopOnly": {
              "type": "boolean"
            }
          },
          "required": [
            "floatAmp",
            "spinSpeed"
          ],
          "patternProperties": {
            "^x-": {}
          },
          "additionalProperties": false
        },
        "appear": {
          "$ref": "#/$defs/time"
        },
        "dissolve": {
          "$ref": "#/$defs/time"
        },
        "locked": {
          "type": "boolean"
        },
        "by": {
          "enum": [
            "ai",
            "human"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 0,
          "maxLength": 2000
        },
        "tableId": {
          "oneOf": [
            {
              "type": "null"
            },
            {
              "$ref": "#/$defs/elementId"
            }
          ]
        },
        "slot": {
          "$ref": "#/$defs/slot"
        },
        "position": {
          "$ref": "#/$defs/position"
        },
        "yaw": {
          "type": "number"
        }
      },
      "required": [
        "id",
        "assetId",
        "behavior",
        "scale",
        "appear",
        "dissolve",
        "tableId"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false,
      "oneOf": [
        {
          "required": [
            "position",
            "yaw"
          ],
          "properties": {
            "tableId": {
              "type": "null"
            },
            "slot": false
          }
        },
        {
          "required": [
            "slot"
          ],
          "properties": {
            "tableId": {
              "$ref": "#/$defs/elementId"
            },
            "position": false,
            "yaw": false
          }
        }
      ]
    },
    "slot": {
      "type": "object",
      "properties": {
        "x": {
          "type": "number",
          "minimum": -0.29,
          "maximum": 0.29
        },
        "z": {
          "type": "number",
          "minimum": -0.23,
          "maximum": 0.23
        },
        "yaw": {
          "type": "number"
        }
      },
      "required": [
        "x",
        "z",
        "yaw"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "effect": {
      "type": "object",
      "properties": {
        "id": {
          "$ref": "#/$defs/elementId"
        },
        "type": {
          "enum": [
            "twilight-sky",
            "star-core",
            "floating-emblem",
            "follow-shaft",
            "particle-swarm",
            "floor-sigil",
            "ambient-dust",
            "lotus-relic"
          ]
        },
        "enabled": {
          "type": "boolean"
        },
        "start": {
          "$ref": "#/$defs/time"
        },
        "end": {
          "$ref": "#/$defs/time"
        },
        "intensity": {
          "type": "number",
          "minimum": 0,
          "maximum": 3
        },
        "color": {
          "oneOf": [
            {
              "type": "null"
            },
            {
              "$ref": "#/$defs/color"
            }
          ]
        },
        "density": {
          "type": "number",
          "minimum": 0,
          "maximum": 2
        },
        "motif": {
          "enum": [
            "default",
            "prism",
            "tide",
            "orbit"
          ]
        },
        "variant": {
          "enum": [
            "portal",
            "water",
            "bow"
          ]
        },
        "position": {
          "$ref": "#/$defs/position"
        },
        "locked": {
          "type": "boolean"
        },
        "by": {
          "enum": [
            "ai",
            "human"
          ]
        },
        "notes": {
          "type": "string",
          "minLength": 0,
          "maxLength": 2000
        }
      },
      "required": [
        "id",
        "type",
        "enabled",
        "start",
        "end"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "audio": {
      "type": "object",
      "properties": {
        "source": {
          "oneOf": [
            {
              "type": "object",
              "properties": {
                "kind": {
                  "const": "stage"
                },
                "stageId": {
                  "$ref": "#/$defs/stageId"
                }
              },
              "required": [
                "kind",
                "stageId"
              ],
              "patternProperties": {
                "^x-": {}
              },
              "additionalProperties": false
            },
            {
              "$ref": "#/$defs/localSource"
            },
            {
              "type": "object",
              "properties": {
                "kind": {
                  "const": "none"
                }
              },
              "required": [
                "kind"
              ],
              "patternProperties": {
                "^x-": {}
              },
              "additionalProperties": false
            }
          ]
        },
        "volume": {
          "type": "number",
          "minimum": 0,
          "maximum": 1
        },
        "offsetSec": {
          "type": "number",
          "minimum": -180,
          "maximum": 180
        },
        "fit": {
          "enum": [
            "trim",
            "loop",
            "pad"
          ]
        },
        "stingersEnabled": {
          "type": "boolean"
        }
      },
      "required": [
        "source",
        "volume",
        "offsetSec",
        "fit",
        "stingersEnabled"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    },
    "interactions": {
      "type": "object",
      "properties": {
        "allowIgnite": {
          "type": "boolean"
        },
        "allowPetalPick": {
          "type": "boolean"
        },
        "allowWaveRipple": {
          "type": "boolean"
        },
        "allowPalmMode": {
          "type": "boolean"
        },
        "allowXrayLens": {
          "type": "boolean"
        },
        "allowPropGrab": {
          "type": "boolean"
        }
      },
      "required": [
        "allowIgnite",
        "allowPetalPick",
        "allowWaveRipple",
        "allowPalmMode",
        "allowXrayLens",
        "allowPropGrab"
      ],
      "patternProperties": {
        "^x-": {}
      },
      "additionalProperties": false
    }
  }
};

export const defaults = {
  "stages": {
    "celestial-pavilion": {
      "name": "天宫镜水",
      "subtitle": "Celestial Pavilion",
      "description": "月落镜湖，玉影初醒。\n轻触一瓣流金，拨响湖上的弦。"
    },
    "prism-nova": {
      "name": "星穹棱镜",
      "subtitle": "Prism Nova",
      "description": "棱镜折开星光，舞步踏亮穹顶。\n伸手接住一束光，加入这场合奏。"
    },
    "abyssal-aurora": {
      "name": "深渊极光",
      "subtitle": "Abyssal Aurora",
      "description": "深海静下来，极光漫过石柱。\n挥动指尖，让海底响起回声。"
    },
    "cyber-observatory": {
      "name": "赛博星轨",
      "subtitle": "Cyber Observatory",
      "description": "星环转动，时针与鼓点重合。\n轻拨一道星轨，改变银河的节奏。"
    }
  },
  "objectSplats": {
    "display-table": 13038,
    "jake": 1691,
    "kunkun": 2148,
    "shiba": 1732,
    "squirtle": 2739,
    "yes_hand": 5402
  },
  "budget": {
    "maxProp": 20000,
    "props": 60000,
    "desktop": 300000,
    "overlay": 2,
    "windowSeconds": 8
  },
  "cast": [
    {
      "id": "actor-main",
      "role": "primary",
      "source": {
        "kind": "catalog",
        "assetId": "id01"
      },
      "position": [
        0,
        0,
        0
      ],
      "yaw": 0,
      "height": 1.6,
      "grounded": true,
      "by": "ai",
      "locked": false
    }
  ],
  "effects": [
    {
      "id": "fx-twilight-sky",
      "type": "twilight-sky",
      "enabled": true,
      "start": 0,
      "end": "awaken+0.1",
      "intensity": 1,
      "by": "ai"
    },
    {
      "id": "fx-star-core",
      "type": "star-core",
      "enabled": true,
      "start": 0,
      "end": "awaken-2.55",
      "intensity": 1,
      "by": "ai"
    },
    {
      "id": "fx-floating-emblem",
      "type": "floating-emblem",
      "enabled": true,
      "start": "petal",
      "end": "freeze",
      "intensity": 1,
      "by": "ai",
      "motif": "default"
    },
    {
      "id": "fx-follow-shaft",
      "type": "follow-shaft",
      "enabled": true,
      "start": "awaken",
      "end": "dissolve",
      "intensity": 1,
      "by": "ai"
    },
    {
      "id": "fx-particle-swarm",
      "type": "particle-swarm",
      "enabled": true,
      "start": "awaken",
      "end": "end",
      "intensity": 1,
      "by": "ai",
      "motif": "default",
      "density": 1
    },
    {
      "id": "fx-floor-sigil",
      "type": "floor-sigil",
      "enabled": false,
      "start": "awaken",
      "end": "dissolve",
      "intensity": 0.85,
      "by": "ai",
      "variant": "portal"
    },
    {
      "id": "fx-ambient-dust",
      "type": "ambient-dust",
      "enabled": false,
      "start": 0,
      "end": "end",
      "intensity": 0.8,
      "by": "ai"
    },
    {
      "id": "fx-lotus-relic",
      "type": "lotus-relic",
      "enabled": false,
      "start": "awaken",
      "end": "end",
      "intensity": 1,
      "by": "ai",
      "position": [
        0.45,
        1,
        0.85
      ]
    }
  ],
  "interactions": {
    "allowIgnite": true,
    "allowPetalPick": true,
    "allowWaveRipple": true,
    "allowPalmMode": true,
    "allowXrayLens": true,
    "allowPropGrab": true
  }
};
