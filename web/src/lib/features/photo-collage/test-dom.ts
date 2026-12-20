import { tick } from 'svelte';
import { vi } from 'vitest';
import { page, type Locator } from 'vitest/browser';

// Small DOM-testing helpers for the collage specs, built on Vitest browser mode.
export { cleanup, render } from 'vitest-browser-svelte';

type Role = Parameters<Locator['getByRole']>[0];
type RoleOptions = { name?: string | RegExp; exact?: boolean };
type Root = Pick<Locator, 'getByRole' | 'getByLabelText'>;

const waitOptions = { timeout: 2000, interval: 20 };

export const waitFor = <T>(callback: () => T | Promise<T>) => vi.waitFor(callback, waitOptions);

const queries = (root: Root) => {
  const byRole = (role: Role, { name }: RoleOptions = {}) =>
    root.getByRole(role, name === undefined ? {} : { name, exact: true });
  return {
    getByRole: (role: Role, options?: RoleOptions) => byRole(role, options).element() as HTMLElement,
    queryByRole: (role: Role, options?: RoleOptions) => byRole(role, options).query() as HTMLElement | null,
    findByRole: (role: Role, options?: RoleOptions) => waitFor(() => byRole(role, options).element() as HTMLElement),
    getByLabelText: (text: string | RegExp) => root.getByLabelText(text, { exact: true }).element() as HTMLElement,
  };
};

export const screen = queries(page);
export const within = (element: Element) => queries(page.elementLocator(element));

const dispatch = async (element: Element, event: Event) => {
  element.dispatchEvent(event);
  await tick();
};

type TargetInit = { target: { value?: string; files?: File[] } };

const assignTarget = (element: Element, { target }: TargetInit) => {
  if (target.files) {
    Object.defineProperty(element, 'files', { configurable: true, value: target.files });
  }
  if (target.value !== undefined) {
    (element as HTMLInputElement).value = target.value;
  }
};

export const fireEvent = {
  click: (element: Element) =>
    dispatch(element, new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, button: 0 })),
  change: (element: Element, init: TargetInit) => {
    assignTarget(element, init);
    return dispatch(element, new Event('change', { bubbles: true }));
  },
  input: (element: Element, init: TargetInit) => {
    assignTarget(element, init);
    return dispatch(element, new InputEvent('input', { bubbles: true, composed: true }));
  },
  keyDown: (element: Element, init: KeyboardEventInit) =>
    dispatch(element, new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init })),
};
