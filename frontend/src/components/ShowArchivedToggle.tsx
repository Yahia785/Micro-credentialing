import styles from './ShowArchivedToggle.module.css';

interface ShowArchivedToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** Admin lists leave archived assessments (old deployments) out; this brings them back. */
export function ShowArchivedToggle({ checked, onChange }: ShowArchivedToggleProps) {
  return (
    <label className={styles.toggle}>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      Show archived
    </label>
  );
}
