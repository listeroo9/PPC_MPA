"use client";

import * as React from "react";
import { OverlayOpenContext, useFrozenWhileClosed, useRestoreFocusToOpener } from "./restoreFocus";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";

import { cn } from "./utils";

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return (
    <OverlayOpenContext.Provider value={props.open}>
      <DialogPrimitive.Root data-slot="dialog" {...props} />
    </OverlayOpenContext.Provider>
  );
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => {
  return (
    <DialogPrimitive.Overlay
      ref={ref}
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 duration-(--motion-overlay) data-[state=closed]:duration-(--motion-exit) ease-(--motion-ease-out) data-[state=closed]:ease-(--motion-ease-in) fixed inset-0 z-50 bg-scrim",
        className,
      )}
      {...props}
    />
  );
});
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

/**
 * Structured sizes: sm 420 (confirmations), md 720 (forms), lg 960 (editors). A sized dialog is a flex column:
 * <DialogHeader/> and <DialogFooter/> stay put and only <DialogBody/> scrolls. md and lg become a full-screen sheet
 * on phones. Dialogs that pass no size keep their own layout (they only gain the viewport-height safety net).
 */
type DialogSize = "sm" | "md" | "lg";

const SIZE_CLASSES: Record<DialogSize, string> = {
  sm: "sm:max-w-[420px]",
  md: "sm:max-w-[720px] max-sm:zoom-in-100 max-sm:zoom-out-100 max-sm:data-[state=open]:slide-in-from-bottom-3 max-sm:data-[state=closed]:slide-out-to-bottom-3 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0",
  lg: "sm:max-w-[960px] max-sm:zoom-in-100 max-sm:zoom-out-100 max-sm:data-[state=open]:slide-in-from-bottom-3 max-sm:data-[state=closed]:slide-out-to-bottom-3 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0",
};

const STRUCTURE =
  "flex flex-col gap-0 overflow-hidden p-0 [&>[data-slot=dialog-header]]:shrink-0 [&>[data-slot=dialog-header]]:border-b [&>[data-slot=dialog-header]]:border-line [&>[data-slot=dialog-header]]:px-5 [&>[data-slot=dialog-header]]:py-4 [&>[data-slot=dialog-header]]:pr-14 max-sm:[&>[data-slot=dialog-header]]:pt-[calc(1rem+var(--safe-top))] " +
  "[&>[data-slot=dialog-body]]:min-h-0 [&>[data-slot=dialog-body]]:flex-1 [&>[data-slot=dialog-body]]:overflow-y-auto [&>[data-slot=dialog-body]]:overscroll-contain [&>[data-slot=dialog-body]]:px-5 [&>[data-slot=dialog-body]]:py-5 " +
  "[&>[data-slot=dialog-footer]]:shrink-0 [&>[data-slot=dialog-footer]]:border-t [&>[data-slot=dialog-footer]]:border-line [&>[data-slot=dialog-footer]]:bg-surface [&>[data-slot=dialog-footer]]:px-5 [&>[data-slot=dialog-footer]]:py-3 max-sm:[&>[data-slot=dialog-footer]]:pb-[calc(0.75rem+var(--safe-bottom))]";

/**
 * `default`: the shared overlay motion (fade + restrained scale, 240ms in / 150ms out). `layer`: a surface that comes from a control at the TOP of
 * the page (the MEAT assessment, opened from the page's top-right action): it drops in from above (36px, fade, no scale, 380ms) and lifts away
 * upward when it closes (28px, fade, 230ms). Opt-in per dialog; the backdrop keeps its normal fade either way.
 */
type DialogMotion = "default" | "layer";

const MOTION_CLASSES: Record<DialogMotion, string> = {
  default: "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-97 data-[state=open]:zoom-in-97 duration-(--motion-overlay) data-[state=closed]:duration-(--motion-exit) ease-(--motion-ease-out) data-[state=closed]:ease-(--motion-ease-in)",
  layer: "motion-layer-dialog",
};

type DialogContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  overlayClassName?: string;
  onCloseButtonClick?: () => void;
  closeButtonDisabled?: boolean;
  size?: DialogSize;
  motion?: DialogMotion;
};

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(({ className, children, overlayClassName, onCloseButtonClick, closeButtonDisabled, size, motion = "default", onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const restoreFocus = useRestoreFocusToOpener(onOpenAutoFocus, onCloseAutoFocus);
  const content = useFrozenWhileClosed(children);
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        ref={ref}
        data-slot="dialog-content"
        className={cn(
          "glass-overlay text-fg fixed top-[50%] left-[50%] z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto rounded-lg border p-6 shadow-lg sm:max-w-lg",
          MOTION_CLASSES[motion],
          size && SIZE_CLASSES[size],
          size && STRUCTURE,
          className,
        )}
        {...props}
        {...restoreFocus}
      >
        {content}
        {onCloseButtonClick ? (
          <button
            type="button"
            data-slot="dialog-close"
            className="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-3 right-3 max-sm:top-[calc(0.5rem+var(--safe-top))] rounded-md p-2 pointer-coarse:p-3 opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
            aria-label="Close"
            disabled={closeButtonDisabled}
            onClick={onCloseButtonClick}
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </button>
        ) : (
          <DialogPrimitive.Close data-slot="dialog-close" aria-label="Close" disabled={closeButtonDisabled} className="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-3 right-3 max-sm:top-[calc(0.5rem+var(--safe-top))] rounded-md p-2 pointer-coarse:p-3 opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4">
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}

function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-body" className={cn("space-y-4", className)} {...props} />;
}

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => {
  return (
    <DialogPrimitive.Title
      ref={ref}
      data-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  );
});
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => {
  return (
    <DialogPrimitive.Description
      ref={ref}
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
});
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
