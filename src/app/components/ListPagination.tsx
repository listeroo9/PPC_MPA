import { Button } from "./ui/button.tsx";

export function ListPagination({
  count,
  page,
  pageSize,
  hasPrevious,
  hasNext,
  onPageChange,
}: {
  count: number;
  page: number;
  pageSize: number;
  hasPrevious: boolean;
  hasNext: boolean;
  onPageChange: (page: number) => void;
}) {
  if (count === 0) return null;
  const firstItem = (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, count);

  return (
    <div className="mt-4 flex items-center justify-between gap-3 text-sm text-fg-secondary">
      <span>Showing {firstItem}–{lastItem} of {count}</span>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!hasPrevious}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          Previous
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!hasNext}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
