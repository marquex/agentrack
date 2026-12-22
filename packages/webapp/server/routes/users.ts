import { Hono } from "hono";
import { tracker } from "../utils/tracker.js";
import { resultResponse } from "../utils/responses.js";

const users = new Hono();
users.get("/", async (c) => resultResponse(c, await tracker.usersList()));
users.post("/", async (c) => {
  const body = await c.req.json();
  if (!body.name || typeof body.name !== "string" || body.name.trim() === "") {
    return c.json({ error: true, code: "VALIDATION_ERROR", message: "Name is required" }, 400);
  }
  return resultResponse(c, await tracker.usersRegister(body.name.trim()), 201);
});
users.delete("/:name", async (c) => resultResponse(c, await tracker.usersRevoke(c.req.param("name"))));
users.post("/:name/regenerate", async (c) => resultResponse(c, await tracker.usersRegenerate(c.req.param("name"))));
export default users;
