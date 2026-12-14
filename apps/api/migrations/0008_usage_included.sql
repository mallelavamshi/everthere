-- 0008: each usage_entry remembers its window's included allowance (seconds) when it was counted.
-- Pack minutes are used only after a window's included minutes run out, so working out how much of the packs past
-- windows used needs each past window's allowance. A trial's window (1800 s) and the paid windows (9000 s) can't be
-- told apart later from the subscription row alone, because the windows re-anchor when the trial converts.
-- 0 = counted without a usable plan (billing off, demo family): such a window never uses pack minutes.
ALTER TABLE `usage_entry` ADD `included_s` integer DEFAULT 0 NOT NULL;
