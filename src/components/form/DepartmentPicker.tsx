import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';

interface DepartmentOption {
  id: string;
  name: string;
}

interface DepartmentPickerProps {
  departments: DepartmentOption[];
  // In pick order: the first is the main department, the rest get their own copy of the task.
  value: string[];
  onChange: (ids: string[]) => void;
  id?: string;
  disabled?: boolean;
  // Off when the main department is chosen elsewhere and these are only the extras.
  markMain?: boolean;
}

// Toggle chips for one or more departments. The first picked is marked "Main".
export function DepartmentPicker({
  departments,
  value,
  onChange,
  id,
  disabled,
  markMain = true,
}: DepartmentPickerProps) {
  const toggle = (deptId: string) =>
    onChange(value.includes(deptId) ? value.filter((x) => x !== deptId) : [...value, deptId]);

  return (
    <div id={id} role="group" className="flex flex-wrap gap-2">
      {departments.map((d) => {
        const at = value.indexOf(d.id);
        const on = at >= 0;
        return (
          <button
            key={d.id}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => toggle(d.id)}
            className={cn(
              'inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 text-sm transition-colors disabled:opacity-50',
              on
                ? 'border-crimson-500 bg-crimson-600/15 text-white'
                : 'border-graphite-700 text-graphite-300 hover:border-graphite-500 hover:text-white'
            )}
          >
            {on && <Check className="h-3.5 w-3.5 text-crimson-300" />}
            {d.name}
            {markMain && at === 0 && value.length > 1 && (
              <span className="rounded bg-crimson-600 px-1 text-[10px] font-semibold uppercase leading-4 text-white">
                Main
              </span>
            )}
          </button>
        );
      })}
      {departments.length === 0 && <p className="text-sm text-graphite-500">No departments yet.</p>}
    </div>
  );
}
