-- When each rack/game in rack_history was won, one time per entry, so racks
-- from matches played side by side (several live games open at once) can be
-- put back in the order they were played.
-- live_games: stamped by the trigger below whenever rack_history changes, so
-- both players' devices and older app versions record the same server time.
-- scores: copied from the live game when it is saved.
-- Rows from before this column have no times; the app only trusts times that
-- match rack_history one to one.
ALTER TABLE public.live_games
  ADD COLUMN rack_times TIMESTAMP WITH TIME ZONE[] NOT NULL DEFAULT '{}';

ALTER TABLE public.scores
  ADD COLUMN rack_times TIMESTAMP WITH TIME ZONE[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.stamp_live_game_rack_times()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  kept_rack_count INTEGER := 0;
BEGIN
  -- Racks before the first undone or replaced one keep their time; every
  -- rack after that was won in this update. Clients never write the times.
  WHILE kept_rack_count < LEAST(cardinality(OLD.rack_history), cardinality(NEW.rack_history))
    AND OLD.rack_history[kept_rack_count + 1] = NEW.rack_history[kept_rack_count + 1]
  LOOP
    kept_rack_count := kept_rack_count + 1;
  END LOOP;

  NEW.rack_times := OLD.rack_times[1:kept_rack_count]
    || array_fill(now(), ARRAY[cardinality(NEW.rack_history) - kept_rack_count]);
  RETURN NEW;
END;
$$;

CREATE TRIGGER stamp_live_game_rack_times
  BEFORE UPDATE ON public.live_games
  FOR EACH ROW
  EXECUTE FUNCTION public.stamp_live_game_rack_times();
