/** Pure validation for the persisted roadmap/milestone event store. No I/O or service imports. */
export interface ValidatedRoadmapStore {
  version: 1;
  roadmaps: Record<string, unknown[]>;
  milestones: Record<string, unknown[]>;
}

const ROADMAP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISSUE_ID = /^[0-9a-z]{10}$/;
const MILESTONE_KEYS = [
  "title",
  "description",
  "roadmapId",
  "targetCompletionDate",
  "triggerIssueId",
  "assignee",
] as const;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key));
const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
const timestamp = (value: unknown) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(Date.parse(value)).toISOString() === value;
function validDate(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
  );
}
function validFields(
  fields: Record<string, unknown>,
  issueIds?: ReadonlySet<string>,
): string | undefined {
  if (!text(fields["title"]) || typeof fields["description"] !== "string")
    return "title or description is malformed";
  if (typeof fields["roadmapId"] !== "string" || !ROADMAP_ID.test(fields["roadmapId"]))
    return "roadmapId is malformed";
  if (!validDate(fields["targetCompletionDate"]))
    return "targetCompletionDate is not a valid calendar date";
  const trigger = fields["triggerIssueId"];
  if (trigger !== null && (typeof trigger !== "string" || !ISSUE_ID.test(trigger)))
    return "triggerIssueId is malformed";
  if (trigger !== null && issueIds && !issueIds.has(trigger as string))
    return `trigger issue '${String(trigger)}' does not exist`;
  if (fields["assignee"] !== null && !text(fields["assignee"])) return "assignee is malformed";
  return undefined;
}

/** Returns the first precise validation diagnostic, or undefined for valid data. */
export function validateRoadmapStore(
  value: unknown,
  issueIds?: ReadonlySet<string>,
): string | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["version", "roadmaps", "milestones"]) ||
    value["version"] !== 1 ||
    !isRecord(value["roadmaps"]) ||
    !isRecord(value["milestones"])
  )
    return "roadmap store envelope is malformed";
  const roadmapIds = new Set<string>();
  for (const [id, raw] of Object.entries(value["roadmaps"])) {
    if (!ROADMAP_ID.test(id) || !Array.isArray(raw) || raw.length === 0)
      return `roadmap '${id}' has invalid event history`;
    roadmapIds.add(id);
    for (const [index, event] of raw.entries()) {
      if (
        !isRecord(event) ||
        !exactKeys(event, ["type", "timestamp", "author", "content"]) ||
        !timestamp(event["timestamp"]) ||
        !text(event["author"]) ||
        !isRecord(event["content"]) ||
        event["type"] !== (index === 0 ? "roadmap-created" : "roadmap-updated") ||
        !exactKeys(event["content"], ["title"]) ||
        !text(event["content"]["title"])
      )
        return `roadmap '${id}' event ${index} is malformed`;
    }
  }
  for (const [id, raw] of Object.entries(value["milestones"])) {
    if (!ROADMAP_ID.test(id) || !Array.isArray(raw) || raw.length === 0)
      return `milestone '${id}' has invalid event history`;
    let fields: Record<string, unknown> | undefined;
    for (const [index, event] of raw.entries()) {
      if (
        !isRecord(event) ||
        !exactKeys(event, ["type", "timestamp", "author", "content"]) ||
        !timestamp(event["timestamp"]) ||
        !text(event["author"]) ||
        !isRecord(event["content"]) ||
        event["type"] !== (index === 0 ? "milestone-created" : "milestone-updated")
      )
        return `milestone '${id}' event ${index} is malformed`;
      if (index === 0) {
        if (!exactKeys(event["content"], MILESTONE_KEYS))
          return `milestone '${id}' creation content is malformed`;
        fields = { ...event["content"] };
      } else {
        if (
          Object.keys(event["content"]).some(
            (key) => !(MILESTONE_KEYS as readonly string[]).includes(key),
          )
        )
          return `milestone '${id}' update contains unsupported fields`;
        fields = { ...fields, ...event["content"] };
      }
      const error = fields && validFields(fields, issueIds);
      if (error) return `milestone '${id}' ${error}`;
    }
    if (!fields || !roadmapIds.has(fields["roadmapId"] as string))
      return `milestone '${id}' refers to a missing roadmap`;
  }
  return undefined;
}
