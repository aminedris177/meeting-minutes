// اختيار الحالات اللي تظهر في ملف المتابعة: checkbox لكل حالة، ولازم واحدة على الأقل.
import type { TaskStatus } from '../db/types';
import { ALL_STATUSES, toggleStatus } from '../domain/exportStatuses';
import { t } from '../i18n';

export function ExportStatusPicker({ value, onChange }: { value: TaskStatus[]; onChange: (v: TaskStatus[]) => void }) {
  const st = t().task.statuses;
  const last = value.length === 1;
  return (
    <div class="status-checks">
      {ALL_STATUSES.map((s) => {
        const on = value.includes(s);
        return (
          <label class="check-row" key={s}>
            <input type="checkbox" checked={on} disabled={on && last} onChange={(e) => onChange(toggleStatus(value, s, e.currentTarget.checked))} />
            <span class={`status s-${s}`}>{st[s]}</span>
          </label>
        );
      })}
      {last && <small class="muted">{t().exportSet.atLeastOne}</small>}
    </div>
  );
}
