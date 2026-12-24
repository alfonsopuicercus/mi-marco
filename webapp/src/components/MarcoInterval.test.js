// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { nextTick } from "vue";
import RotationSchedule from "../../src-es/components/RotationSchedule.vue";
import { mountApp } from "../test/mount.js";
let wrapper;
afterEach(() => wrapper?.unmount());
const click = async (label) => {
  [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label).click();
  await nextTick();
};
it("offers fixed intervals separately from calendar windows and retains the anchor on unrelated edits", async () => {
  const stored = "@every 45 1798029017";
  wrapper = mountApp(RotationSchedule, {
    props: { modelValue: [{ id: "12345678", cron: [stored] }] },
    attachTo: document.body,
  });
  expect(wrapper.text()).toContain("Cada 45 minutos");
  await wrapper.find('[data-testid="schedule-row"]').trigger("click");
  const state = wrapper.vm.$.setupState;
  expect(state.draft.mode).toBe("elapsed");
  expect(state.elapsedItems.map((x) => x.value)).toEqual([2, 5, 10, 15, 30, 45, 60, 120, 300]);
  state.draft.order = "sequential";
  await click("Listo");
  expect(wrapper.emitted("update:modelValue").at(-1)[0][0].cron).toEqual([stored]);
  await click("Añadir horario");
  await click("Intervalo fijo");
  expect(state.draft.mode).toBe("elapsed");
  state.draft.elapsedMinutes = 300;
  await nextTick();
  expect(state.draftValid).toBe(true);
  await click("Listo");
  const out = wrapper.emitted("update:modelValue").at(-1)[0];
  expect(out[0].cron).toEqual([stored]);
  expect(out[1].cron[0]).toMatch(/^@every 300 \d{10}$/);
});
