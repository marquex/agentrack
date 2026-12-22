import { Tracker } from "../../../src/core/tracker";

const [root, workerArg, countArg, sharedIssueId] = process.argv.slice(2);
if (!root || !workerArg || !countArg || !sharedIssueId) {
  throw new Error("Expected root, worker index, operation count, and shared issue ID");
}

const worker = Number(workerArg);
const count = Number(countArg);
const tracker = new Tracker(root);
const createIds: string[] = [];
const commentIds: string[] = [];
const relationshipIds: string[] = [];

for (let operation = 0; operation < count; operation += 1) {
  const created = await tracker.create({ title: `process-${worker}-issue-${operation}` });
  if (!("id" in created)) throw new Error(`Create failed: ${JSON.stringify(created)}`);
  createIds.push(created.id);

  const updated = await tracker.update(created.id, {
    description: `updated-${worker}-${operation}`,
  });
  if (updated.result !== "OK") throw new Error(`Update failed: ${JSON.stringify(updated)}`);

  const comment = await tracker.commentsAdd(sharedIssueId, {
    content: `process-${worker}-comment-${operation}`,
  });
  if (comment.result !== "OK") throw new Error(`Comment failed: ${JSON.stringify(comment)}`);
  commentIds.push(comment.commentId);

  const relation = await tracker.blockagesAdd(created.id, { blockerIds: [sharedIssueId] });
  if (relation.result !== "OK") throw new Error(`Relationship failed: ${JSON.stringify(relation)}`);
  relationshipIds.push(created.id);
}

process.stdout.write(JSON.stringify({ worker, createIds, commentIds, relationshipIds }));
