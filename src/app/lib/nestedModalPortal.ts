const nestedPortalSelector = '[data-modal-nested-content="true"]';

export function hasOpenNestedModalPortal() {
  return Array.from(document.querySelectorAll(nestedPortalSelector))
    .some((element) => element.getAttribute("data-state") === "open" && element.getClientRects().length > 0);
}

export function eventIsFromNestedModalPortal(event: Event) {
  return event.composedPath().some(
    (target) => target instanceof Element && target.matches(`${nestedPortalSelector}, ${nestedPortalSelector} *`),
  );
}
