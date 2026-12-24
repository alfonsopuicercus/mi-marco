// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import router from "./index.js";

vi.mock("../views/MainApp.vue", () => ({ default: { name: "MainApp" } }));
vi.mock("../views/ProvisionPage.vue", () => ({ default: { name: "ProvisionPage" } }));
vi.mock("../views/LandingPage.vue", () => ({ default: { name: "LandingPage" } }));

it("opens the original UI directly without redirecting to the Spanish page", async () => {
  await router.push("/original");
  expect(router.currentRoute.value.name).toBe("main");
  expect(router.currentRoute.value.path).toBe("/original");
  expect(router.currentRoute.value.matched[0].components.default.name).toBe("MainApp");
});

it("retains the original provisioning routes", () => {
  expect(router.resolve("/provision").name).toBe("provision");
  expect(router.resolve("/").name).toBe("main");
});
