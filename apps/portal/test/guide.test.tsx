// @vitest-environment happy-dom
// The how-to guide: its token route example names this deployment, so a copied one never signs people in to another.
import { expect, it } from "vitest";
import { render } from "preact";
import { createApi } from "../src/api";
import type { Auth } from "../src/auth";
import { GuideScreen } from "../src/screens/Guide";
import { StoreProvider } from "../src/store";

it("the token route example passes this deployment's address to both calls", async () => {
  location.hash = "#/guide/sdk";
  const root = document.createElement("div");
  document.body.append(root);
  const api = createApi(async () => new Response(JSON.stringify({ sites: [] })));
  render(
    <StoreProvider api={api} auth={{} as Auth}>
      <GuideScreen />
    </StoreProvider>,
    root,
  );
  const route = [...root.querySelectorAll("pre")].map((p) => p.textContent ?? "").find((t) => t.includes("signAssertion({"));
  expect(route).toContain(`signAssertion({\n    base: "${location.origin}",`);
  expect(route).toContain(`exchange({ base: "${location.origin}", assertion })`);
});
