const nestedPortalSelector = '[data-modal-nested-content="true"]';

/**
 * `ignore` is a selector for the caller's OWN content. A layer that marks itself `data-modal-nested-content` (so the dialog beneath it
 * stays put) must not count itself as "another nested layer" in its own Escape / outside-press guard, or it can never be dismissed.
 */
export function hasOpenNestedModalPortal(ignore?: string) {
  return Array.from(document.querySelectorAll(nestedPortalSelector))
    .some((element) => !(ignore && element.matches(ignore)) && element.getAttribute("data-state") === "open" && element.getClientRects().length > 0);
}

export function eventIsFromNestedModalPortal(event: Event, ignore?: string) {
  return event.composedPath().some(
    (target) => target instanceof Element
      && target.matches(`${nestedPortalSelector}, ${nestedPortalSelector} *`)
      && !(ignore && target.closest(nestedPortalSelector)?.matches(ignore)),
  );
}
