-- Backtest chat workspace: each thread can carry a display title (docs/prd/ai-agent-competition.md).
ALTER TABLE sandbox_chat_threads ADD COLUMN title text;
