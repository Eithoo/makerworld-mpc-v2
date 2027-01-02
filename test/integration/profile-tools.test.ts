import { describe, expect, it } from "vitest";
import { myProfile, TOKEN } from "../fixtures/account.js";
import * as data from "../fixtures/data.js";
import { accountRoutes, connect, fakeApi, json, publicRoutes, writeRoutes } from "../helpers.js";

const OWN_MODEL_ID = 40999;

/** A model of the signed-in account: profile 109644 is its own, 40704 and 555 are by other people. */
function ownDesign(extra: Record<string, unknown> = {}) {
  const design = structuredClone(data.design);
  Object.assign(design.instances[1]!, { instanceCreator: myProfile });
  return {
    ...design,
    id: OWN_MODEL_ID,
    designCreator: myProfile,
    ...extra,
  };
}

describe("manage_print_profile", () => {
  it("has no outputSchema and requires login when no token is configured", async () => {
    const s = await connect(fakeApi([]));
    try {
      const tool = (await s.client.listTools()).tools.find((t) => t.name === "manage_print_profile");
      expect(tool).toBeDefined();
      expect(tool?.outputSchema).toBeUndefined();

      const res = await s.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 109644,
        visibility: "private",
      });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("login");
    } finally {
      await s.close();
    }
  });

  it("changes visibility with design_id after confirmation, checks ownership, skips no-ops, and rejects missing profiles", async () => {
    const onlineDesign = ownDesign();
    const offlineDesign = ownDesign();
    (offlineDesign.instances[1] as { status?: number }).status = 3;
    const onlineStatusDesign = ownDesign();
    (onlineStatusDesign.instances[1] as { status?: number }).status = 1;
    let currentDesign: unknown = onlineDesign;
    const prompts: string[] = [];

    const api = fakeApi([
      ({ method, path }) => {
        if (method === "GET" && path === `/design-service/design/${OWN_MODEL_ID}`) return json(currentDesign);
        return undefined;
      },
      ...accountRoutes,
      writeRoutes,
      ...publicRoutes,
    ]);
    const s = await connect(api, {
      token: TOKEN,
      elicit: (msg) => {
        prompts.push(msg);
        return { action: "accept", content: { confirm: true } };
      },
    });
    try {
      const hide = await s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 109644,
        visibility: "private",
      });
      expect(hide.isError, hide.text).toBeFalsy();
      expect(hide.structured?.changed).toBe(true);
      expect(hide.text).toContain("written by MakerWorld users");
      expect(prompts[0]).toContain("14min44s, PLA Basic, A1");
      expect(prompts[0]).toContain("Benchy Test Boat");
      expect(api.calls.some((c) => c.path === "/design-service/my/instance/109644/offline")).toBe(true);

      // No-op when profile already has status: 3
      currentDesign = offlineDesign;
      const callsBefore = api.calls.length;
      const noopHide = await s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 109644,
        visibility: "private",
      });
      expect(noopHide.isError).toBeFalsy();
      expect(noopHide.structured?.changed).toBe(false);
      expect(noopHide.text).toContain("already private");
      expect(prompts).toHaveLength(1);

      // Back to public from status: 3
      const show = await s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 109644,
        visibility: "public",
      });
      expect(show.isError).toBeFalsy();
      expect(
        api.calls.slice(callsBefore).some((c) => c.path === "/design-service/my/instance/109644/online"),
      ).toBe(true);

      // No-op when profile already has status: 1
      currentDesign = onlineStatusDesign;
      const noopShow = await s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 109644,
        visibility: "public",
      });
      expect(noopShow.isError).toBeFalsy();
      expect(noopShow.structured?.changed).toBe(false);
      expect(noopShow.text).toContain("already public");

      // Profile not on the model
      const wrong = await s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 999999,
        visibility: "private",
      });
      expect(wrong.isError).toBe(true);
      expect(wrong.text).toContain(`not found on model ${OWN_MODEL_ID}`);

      // Foreign profile on a foreign model is rejected before prompting
      const foreign = await s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: 40146,
        profile_id: 109644,
        visibility: "private",
      });
      expect(foreign.isError).toBe(true);
      expect(foreign.text).toContain("belongs to another creator");
    } finally {
      await s.close();
    }
  });

  it("changes only the account's own profiles, on its own and on other people's models", async () => {
    const foreignModel = { ...ownDesign(), id: 40146, designCreator: data.design.designCreator };
    const noCreator = ownDesign({ id: 41000 });
    Object.assign(noCreator.instances[1]!, { instanceCreator: undefined });
    const designs: Record<string, unknown> = {
      [`/design-service/design/${OWN_MODEL_ID}`]: ownDesign(),
      "/design-service/design/40146": foreignModel,
      "/design-service/design/41000": noCreator,
    };
    const api = fakeApi([
      ({ method, path }) => (method === "GET" && designs[path] ? json(designs[path]) : undefined),
      ...accountRoutes,
      writeRoutes,
      ...publicRoutes,
    ]);
    const s = await connect(api, { token: TOKEN });
    const hide = (design_id: number, profile_id: number) =>
      s.call("manage_print_profile", {
        action: "set_visibility",
        design_id,
        profile_id,
        visibility: "private",
        user_confirmed: true,
      });
    const puts = () => api.calls.filter((c) => c.method === "PUT").map((c) => c.path);
    try {
      // Someone else's profile on an own model.
      const other = await hide(OWN_MODEL_ID, 555);
      expect(other.isError).toBe(true);
      expect(other.text).toContain("belongs to another creator (@printpal)");

      // No creator in the answer: nobody can tell whose profile it is.
      const unknown = await hide(41000, 109644);
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain("did not say who created");
      expect(puts()).toEqual([]);

      // An own profile on someone else's model.
      const own = await hide(40146, 109644);
      expect(own.isError, own.text).toBeFalsy();
      expect(own.text).toContain("by @");
      expect(puts()).toEqual(["/design-service/my/instance/109644/offline"]);
    } finally {
      await s.close();
    }
  });

  it("checks against the model as it is now, not against a cached answer", async () => {
    const design = ownDesign();
    Object.assign(design.instances[1]!, { status: 1 });
    const api = fakeApi([
      ({ method, path }) =>
        method === "GET" && path === `/design-service/design/${OWN_MODEL_ID}` ? json(design) : undefined,
      ...accountRoutes,
      writeRoutes,
      ...publicRoutes,
    ]);
    const s = await connect(api, { token: TOKEN });
    const show = () =>
      s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 109644,
        visibility: "public",
        user_confirmed: true,
      });
    const reorder = () =>
      s.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [40704, 109644, 555],
        user_confirmed: true,
      });
    try {
      expect((await show()).structured?.changed).toBe(false);
      // Hidden on the website in the meantime.
      Object.assign(design.instances[1]!, { status: 3 });
      expect((await show()).structured?.changed).toBe(true);

      expect((await reorder()).structured?.changed).toBe(false);
      // Reordered on the website in the meantime.
      design.instances.reverse();
      expect((await reorder()).structured?.changed).toBe(true);
    } finally {
      await s.close();
    }
  });

  it("looks up profile without design_id across myPrintProfiles and handles >200 profiles cleanly", async () => {
    const api = fakeApi([...accountRoutes, writeRoutes, ...publicRoutes]);
    const s = await connect(api, { token: TOKEN });
    try {
      // Missing profile when list is complete (< 50 hits)
      const missing = await s.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 999999,
        visibility: "private",
      });
      expect(missing.isError).toBe(true);
      expect(missing.text).toContain("not found among your published print profiles");

      // Found profile 555 in fixture printProfiles -> asks confirmation without elicitation
      const ask = await s.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 555,
        visibility: "private",
      });
      expect(ask.isError).toBe(true);
      expect(ask.text).toContain("0.2 mm nozzle");
      expect(ask.text).toContain("user_confirmed: true");

      const ok = await s.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 555,
        visibility: "private",
        user_confirmed: true,
      });
      expect(ok.isError).toBeFalsy();
      expect(api.calls.some((c) => c.path === "/design-service/my/instance/555/offline")).toBe(true);
    } finally {
      await s.close();
    }

    // Not found in an incomplete lookup (> 200 profiles): asks for design_id, also when confirmed
    const manyApi = fakeApi([
      ({ method, path, query }) => {
        if (method === "GET" && path === "/design-service/my/instance/published") {
          const offset = Number(query.get("offset") ?? 0);
          const hits = Array.from({ length: 50 }, (_, i) => ({
            id: offset + i + 1,
            title: `P${offset + i + 1}`,
          }));
          return json({ total: 250, hits });
        }
        return undefined;
      },
      ...accountRoutes,
      writeRoutes,
      ...publicRoutes,
    ]);
    const sMany = await connect(manyApi, { token: TOKEN });
    try {
      const beyond = await sMany.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 999999,
        visibility: "private",
        user_confirmed: true,
      });
      expect(beyond.isError).toBe(true);
      expect(beyond.text).toContain("not among the first 200 print profiles");
      expect(beyond.text).toContain("Pass design_id");
      expect(manyApi.calls.filter((c) => c.method === "PUT")).toEqual([]);
    } finally {
      await sMany.close();
    }
  });

  it("reorders own-model profiles after confirmation, validates ownership & full list, and flattens multiline titles", async () => {
    const multilineDesign = ownDesign({ title: "Line1\nLine2" });
    multilineDesign.instances[0]!.title = "First\nInjected";
    const prompts: string[] = [];
    const api = fakeApi([
      ({ method, path }) => {
        if (method === "GET" && path === `/design-service/design/${OWN_MODEL_ID}`) {
          return json(multilineDesign);
        }
        return undefined;
      },
      ...accountRoutes,
      writeRoutes,
      ...publicRoutes,
    ]);
    const sAccept = await connect(api, {
      token: TOKEN,
      elicit: (msg) => {
        prompts.push(msg);
        return { action: "accept", content: { confirm: true } };
      },
    });
    try {
      const reo = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [109644, 40704, 555],
      });
      expect(reo.isError, reo.text).toBeFalsy();
      expect(reo.structured?.changed).toBe(true);
      expect(reo.text).toContain("written by MakerWorld users");
      expect(prompts[0]).toContain('1. "14min44s, PLA Basic, A1" (109644)');
      expect(prompts[0]).toContain('2. "First Injected" (40704)');
      expect(prompts[0]).toContain('3. "0.2 mm nozzle" (555)');
      expect(prompts[0]).toContain('"Line1 Line2"');
      expect(prompts[0]).toContain("by @printpal");
      const putCall = api.calls.find(
        (c) => c.method === "PUT" && c.path === `/design-service/design/${OWN_MODEL_ID}/instancesOrder`,
      );
      expect(JSON.parse(putCall!.body)).toEqual({ instanceIds: [109644, 40704, 555] });

      // No-op when order matches current design.instances
      const noop = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [40704, 109644, 555],
      });
      expect(noop.isError).toBeFalsy();
      expect(noop.structured?.changed).toBe(false);
      expect(prompts).toHaveLength(1);

      // Foreign model rejected before prompting
      const foreign = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: 40146,
        profile_ids: [109644, 40704, 555],
      });
      expect(foreign.isError).toBe(true);
      expect(foreign.text).toContain("Only the model's creator can reorder");

      // Duplicate, unknown, and missing profile ids rejected
      const dup = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [40704, 40704, 555],
      });
      expect(dup.isError).toBe(true);
      expect(dup.text).toContain("duplicate");

      const unknown = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [40704, 109644, 999999],
      });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain("999999");

      const missing = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [40704, 109644],
      });
      expect(missing.isError).toBe(true);
      expect(missing.text).toContain("missing: 555");

      // Conflicting / missing parameters
      const badVis = await sAccept.call("manage_print_profile", {
        action: "set_visibility",
        profile_id: 109644,
        visibility: "private",
        profile_ids: [109644],
      });
      expect(badVis.isError).toBe(true);

      const badReo = await sAccept.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [109644, 40704, 555],
        visibility: "public",
      });
      expect(badReo.isError).toBe(true);
    } finally {
      await sAccept.close();
    }

    // Declined confirmation performs zero PUT calls
    const putsBefore = api.calls.filter((c) => c.method === "PUT").length;
    const sDecline = await connect(api, { token: TOKEN, elicit: () => ({ action: "decline" }) });
    try {
      const decVis = await sDecline.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 109644,
        visibility: "private",
      });
      expect(decVis.isError).toBe(true);
      const decReo = await sDecline.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [109644, 40704, 555],
      });
      expect(decReo.isError).toBe(true);
      expect(api.calls.filter((c) => c.method === "PUT").length).toBe(putsBefore);
    } finally {
      await sDecline.close();
    }
  });

  it("enforces MW_REQUIRE_ELICITATION by rejecting user_confirmed without a dialog", async () => {
    const api = fakeApi([
      ({ method, path }) => {
        if (method === "GET" && path === `/design-service/design/${OWN_MODEL_ID}`) return json(ownDesign());
        return undefined;
      },
      ...accountRoutes,
      writeRoutes,
      ...publicRoutes,
    ]);
    const s = await connect(api, { token: TOKEN, env: { MW_REQUIRE_ELICITATION: "true" } });
    try {
      const vis = await s.call("manage_print_profile", {
        action: "set_visibility",
        design_id: OWN_MODEL_ID,
        profile_id: 109644,
        visibility: "private",
        user_confirmed: true,
      });
      expect(vis.isError).toBe(true);
      expect(vis.text).toContain("requires a confirmation dialog");

      const reo = await s.call("manage_print_profile", {
        action: "reorder",
        design_id: OWN_MODEL_ID,
        profile_ids: [109644, 40704, 555],
        user_confirmed: true,
      });
      expect(reo.isError).toBe(true);
      expect(reo.text).toContain("requires a confirmation dialog");
      expect(api.calls.filter((c) => c.method === "PUT")).toEqual([]);
    } finally {
      await s.close();
    }
  });
});
