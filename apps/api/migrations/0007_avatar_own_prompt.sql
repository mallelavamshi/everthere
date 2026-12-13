-- 1: calls with this avatar use only the agent's own prompt and knowledge in Napster. EverThere sends no child
-- profile, opening line or session context (set by hand, for an agent whose prompt is edited in Napster).
ALTER TABLE `avatar` ADD `own_prompt` integer DEFAULT 0 NOT NULL;
