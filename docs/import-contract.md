# Import file contract

What the app accepts in **Settings → Import JSON**. The machine-readable version is [import-schema.json](import-schema.json); a working file is [import-example.json](import-example.json). Backups made by **Export JSON** are valid import files.

## Shape
A JSON file that is either a list of activities, or an object with an `items` list:

```json
{ "items": [ { "title": "…" } ] }
```

## Fields

| Field | Required | Meaning | Rules |
|---|---|---|---|
| `title` | **yes** | Name of the activity | Non-empty text. Rows without it are rejected. |
| `topic` | no | Topic or area, for example `Tech` | Empty or missing becomes `Other`. Matched to an existing topic regardless of capitalisation. |
| `url` | no | Link to the resource | Only `http://` and `https://` are kept; anything else is removed. |
| `status` | no | `queued`, `in_progress` or `completed` | Anything else becomes `queued`. |
| `notes` | no | Free text | |
| `id` | no | Stable identifier | Generated when missing. |
| `createdAt` | no | When it was added, ISO 8601 | Invalid or missing: taken from `updatedAt`, or now. |
| `updatedAt` | no | When it last changed, ISO 8601 | Invalid or missing: now. |
| `completedAt` | no | When it was completed, ISO 8601 | Used only for `completed`; missing: `updatedAt`. Reports count completed activities on this day. |

Unknown fields are ignored.

## Duplicates
A row is a duplicate, and is skipped, when an activity already exists (or appears earlier in the same file) with:
1. the same `id`, or
2. the same cleaned link: the address without `www.`, `#fragment`, trailing `/` and tracking parameters (`utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`, `ref`), or
3. when there is no link: the same title and topic, ignoring capitalisation and extra spaces.

Existing activities are never changed by an import.

## Result
After every import the app shows how many rows were added, skipped as duplicates, rejected (with the row number and reason) and fixed automatically.

## Prompt for an AI assistant
Copy this text, then paste your list under it:

> Produce one JSON file for the IDP Tracker import. Output only JSON. Use the form `{ "items": [ … ] }`. Each item has a required string `title` and optional `topic` (short text), `url` (an http or https link), `status` (`queued`, `in_progress` or `completed`) and `notes`. Do not invent links. Do not add other fields. Here is my list:
