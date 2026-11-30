import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { isGameType, isPoolGameType, type GameType, type PoolType } from '@/lib/gameTypes';

export type PlayerSide = 'player1' | 'player2';
export type BreakRule = 'alternate' | 'winner_stays';

export interface PoolGameSettings {
  id: string;
  live_game_id: string | null;
  score_id: string | null;
  created_by_user_id: string;
  pool_type: PoolType;
  break_rule: BreakRule;
  first_breaker_side: PlayerSide;
  current_breaker_side: PlayerSide;
  last_rack_winner_side: PlayerSide | null;
  created_at: string;
  updated_at: string;
}

export interface PoolGameSettingsInput {
  pool_type: PoolType;
  break_rule: BreakRule;
  first_breaker_side: PlayerSide;
  current_breaker_side: PlayerSide;
  last_rack_winner_side: PlayerSide | null;
}

export interface Score {
  id: string;
  user_id: string;
  game: GameType;
  opponent_name: string | null;
  opponent_user_id: string | null;
  score: string;
  /** Winner of each rack in play order; player1 is `user_id`. Optional: rows cached before the column existed lack it. */
  rack_history?: PlayerSide[];
  /** When each rack in rack_history was won. Empty for scores saved before rack times were recorded. */
  rack_times?: string[];
  date: string;
  created_at: string;
  updated_at: string;
  pool_settings?: PoolGameSettings;
}

export interface Training {
  id: string;
  user_id: string;
  game: GameType;
  title: string;
  training_date: string;
  notes: string | null;
  duration_minutes: number;
  created_at: string;
  updated_at: string;
}

export interface LiveGame {
  id: string;
  created_by_user_id: string;
  game: GameType;
  opponent_name: string | null;
  opponent_user_id: string | null;
  score1: number;
  score2: number;
  /** Winner of each rack in play order; player1 is the creator. Optional: rows cached before the column existed lack it. */
  rack_history?: PlayerSide[];
  date: string;
  started_at: string;
  created_at: string;
  updated_at: string;
}

export interface LiveGameView extends LiveGame {
  creator_name?: string;
  opponent_user_name?: string;
  pool_settings?: PoolGameSettings;
}

class SupabaseDatabaseService {
  private async resolveUserId(userId?: string): Promise<string> {
    if (userId) return userId;
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');
    return user.id;
  }

  async createScore(
    game: GameType,
    opponent_name: string | null,
    score: string,
    date: string,
    opponent_user_id?: string,
    rackHistory?: PlayerSide[],
    rackTimes?: string[]
  ): Promise<Score> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { data, error } = await supabase
      .from('scores')
      .insert({
        user_id: user.id,
        game,
        opponent_name: opponent_user_id ? null : opponent_name,
        opponent_user_id: opponent_user_id || null,
        score,
        date,
        ...(rackHistory ? { rack_history: rackHistory } : {}),
        ...(rackTimes ? { rack_times: rackTimes } : {}),
      })
      .select()
      .single();

    if (error) throw error;
    return data as Score;
  }

  async getScoresByUserId(userId?: string): Promise<(Score & { friend_name?: string })[]> {
    const currentUserId = await this.resolveUserId(userId);

    const { data, error } = await supabase
      .from('scores')
      .select('*')
      .or(`user_id.eq.${currentUserId},opponent_user_id.eq.${currentUserId}`)
      .order('date', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) throw error;
    
    const friendUserIdByScoreId = new Map<string, string>();
    const friendUserIds = new Set<string>();

    for (const score of data || []) {
      if (!score.opponent_user_id) continue;

      let friendUserId: string | null = null;

      // If current user created the score, show opponent's name.
      if (score.user_id === currentUserId) {
        friendUserId = score.opponent_user_id;
      }
      // If current user is opponent, show creator's name.
      else if (score.opponent_user_id === currentUserId) {
        friendUserId = score.user_id;
      }

      if (friendUserId) {
        friendUserIdByScoreId.set(score.id, friendUserId);
        friendUserIds.add(friendUserId);
      }
    }

    const profileNameByUserId = new Map<string, string>();

    if (friendUserIds.size > 0) {
      const { data: profiles, error: profilesError } = await supabase
        .from('profiles')
        .select('user_id, name')
        .in('user_id', Array.from(friendUserIds));

      if (profilesError) throw profilesError;

      for (const profile of profiles || []) {
        profileNameByUserId.set(profile.user_id, profile.name);
      }
    }

    const enrichedScores = (data || []).map((score) => {
      const friendUserId = friendUserIdByScoreId.get(score.id);
      return {
        ...score,
        friend_name: friendUserId ? profileNameByUserId.get(friendUserId) || null : null,
      };
    });
    
    const scoreIds = (enrichedScores || []).map((score) => score.id);
    const poolSettingsByScoreId = new Map<string, PoolGameSettings>();

    if (scoreIds.length > 0) {
      const { data: poolSettingsRows, error: poolSettingsError } = await supabase
        .from('pool_game_settings')
        .select('*')
        .in('score_id', scoreIds);

      if (poolSettingsError) throw poolSettingsError;

      for (const poolSettings of poolSettingsRows || []) {
        if (poolSettings.score_id) {
          poolSettingsByScoreId.set(poolSettings.score_id, poolSettings as PoolGameSettings);
        }
      }
    }

    return enrichedScores.map((score) => ({
      ...score,
      pool_settings: poolSettingsByScoreId.get(score.id),
    })) as (Score & { friend_name?: string })[];
  }

  async deleteScore(id: string): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { error } = await supabase
      .from('scores')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) throw error;
  }

  async updateScore(id: string, updates: Partial<Score>): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    // Remove fields that shouldn't be updated
    const allowedUpdates = { ...updates };
    delete allowedUpdates.id;
    delete allowedUpdates.user_id;
    delete allowedUpdates.created_at;
    delete allowedUpdates.updated_at;

    const { error } = await supabase
      .from('scores')
      .update(allowedUpdates)
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) throw error;
  }

  async setScorePoolType(scoreId: string, poolType: PoolType): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { data: existingSettings, error: existingSettingsError } = await supabase
      .from('pool_game_settings')
      .select('id')
      .eq('score_id', scoreId)
      .maybeSingle();

    if (existingSettingsError) throw existingSettingsError;

    if (existingSettings?.id) {
      const { error: updateError } = await supabase
        .from('pool_game_settings')
        .update({
          pool_type: poolType,
        })
        .eq('score_id', scoreId);

      if (updateError) throw updateError;
      return;
    }

    const payload: Database['public']['Tables']['pool_game_settings']['Insert'] = {
      live_game_id: null,
      score_id: scoreId,
      created_by_user_id: user.id,
      pool_type: poolType,
      break_rule: 'alternate',
      first_breaker_side: 'player1',
      current_breaker_side: 'player1',
      last_rack_winner_side: null,
    };

    const { error: insertError } = await supabase
      .from('pool_game_settings')
      .insert(payload);

    if (insertError) throw insertError;
  }

  async deleteScorePoolSettings(scoreId: string): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { error } = await supabase
      .from('pool_game_settings')
      .delete()
      .eq('score_id', scoreId)
      .eq('created_by_user_id', user.id);

    if (error) throw error;
  }

  async getUniqueOpponents(userId?: string): Promise<string[]> {
    const currentUserId = await this.resolveUserId(userId);

    // Get both custom opponent names and friend names
    const { data: scores, error } = await supabase
      .from('scores')
      .select('opponent_name, opponent_user_id')
      .eq('user_id', currentUserId);

    if (error) throw error;

    const opponents = new Set<string>();
    const opponentUserIds = Array.from(
      new Set(
        (scores || [])
          .map((score) => score.opponent_user_id)
          .filter((opponentUserId): opponentUserId is string => !!opponentUserId)
      )
    );

    for (const score of scores || []) {
      if (score.opponent_name) {
        opponents.add(score.opponent_name);
      }
    }

    if (opponentUserIds.length > 0) {
      const { data: profiles, error: profilesError } = await supabase
        .from('profiles')
        .select('name')
        .in('user_id', opponentUserIds);

      if (profilesError) throw profilesError;

      for (const profile of profiles || []) {
        if (profile.name) {
          opponents.add(profile.name);
        }
      }
    }

    return Array.from(opponents).sort();
  }

  async createTraining(
    game: GameType,
    title: string,
    trainingDate: string,
    durationMinutes: number,
    notes?: string
  ): Promise<Training> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const payload: Database['public']['Tables']['trainings']['Insert'] = {
      user_id: user.id,
      game,
      title,
      training_date: trainingDate,
      duration_minutes: durationMinutes,
      notes: notes && notes.trim().length > 0 ? notes.trim() : null,
    };

    const { data, error } = await supabase
      .from('trainings')
      .insert(payload)
      .select()
      .single();

    if (error) throw error;
    return data as Training;
  }

  async getTrainingsByUserId(userId?: string): Promise<Training[]> {
    const currentUserId = await this.resolveUserId(userId);

    const { data, error } = await supabase
      .from('trainings')
      .select('*')
      .eq('user_id', currentUserId)
      .order('training_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) throw error;
    return (data || []) as Training[];
  }

  async updateTraining(id: string, updates: Partial<Training>): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const allowedUpdates = { ...updates };
    delete allowedUpdates.id;
    delete allowedUpdates.user_id;
    delete allowedUpdates.created_at;
    delete allowedUpdates.updated_at;

    const { error } = await supabase
      .from('trainings')
      .update(allowedUpdates)
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) throw error;
  }

  async deleteTraining(id: string): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { error } = await supabase
      .from('trainings')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (error) throw error;
  }

  async updateProfile(name: string, email: string): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { error } = await supabase
      .from('profiles')
      .update({ name, email })
      .eq('user_id', user.id);

    if (error) throw error;
  }

  async getFriends(userId?: string): Promise<{ id: string; name: string; email: string }[]> {
    await this.resolveUserId(userId);

    const { data, error } = await supabase
      .rpc('get_user_friends');

    if (error) throw error;

    return data.map((friend) => ({
      id: friend.friend_id,
      name: friend.friend_name,
      email: friend.friend_email
    }));
  }

  async createLiveGame(
    game: GameType,
    opponent_name: string | null,
    date: string,
    opponent_user_id?: string,
    poolSettings?: PoolGameSettingsInput
  ): Promise<LiveGame> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { data, error } = await supabase
      .from('live_games')
      .insert({
        created_by_user_id: user.id,
        game,
        opponent_name: opponent_user_id ? null : opponent_name,
        opponent_user_id: opponent_user_id || null,
        date,
      })
      .select()
      .single();

    if (error) throw error;

    if (isPoolGameType(game) && poolSettings) {
      const { error: poolSettingsError } = await supabase
        .from('pool_game_settings')
        .insert({
          live_game_id: data.id,
          score_id: null,
          created_by_user_id: user.id,
          pool_type: poolSettings.pool_type,
          break_rule: poolSettings.break_rule,
          first_breaker_side: poolSettings.first_breaker_side,
          current_breaker_side: poolSettings.current_breaker_side,
          last_rack_winner_side: poolSettings.last_rack_winner_side,
        });

      if (poolSettingsError) {
        // The live_games row is already committed; without the pool
        // settings the game renders with no breaker and no settings
        // control. Roll it back so a failed insert never leaves a
        // half-created game in the list.
        await supabase.from('live_games').delete().eq('id', data.id);
        throw poolSettingsError;
      }
    }

    return data as LiveGame;
  }

  async getLiveGames(userId?: string): Promise<LiveGameView[]> {
    await this.resolveUserId(userId);

    const { data, error } = await supabase
      .from('live_games')
      .select('*')
      .order('started_at', { ascending: true });

    if (error) throw error;

    const profileIds = Array.from(
      new Set(
        (data || []).flatMap((game) =>
          [game.created_by_user_id, game.opponent_user_id].filter(Boolean)
        )
      )
    );

    const profileNameById = new Map<string, string>();

    if (profileIds.length > 0) {
      const { data: profiles, error: profilesError } = await supabase
        .from('profiles')
        .select('user_id, name')
        .in('user_id', profileIds);

      if (profilesError) throw profilesError;

      for (const profile of profiles || []) {
        profileNameById.set(profile.user_id, profile.name);
      }
    }

    const liveGameIds = (data || []).map((game) => game.id);
    const poolSettingsByLiveGameId = new Map<string, PoolGameSettings>();

    if (liveGameIds.length > 0) {
      const { data: poolSettingsRows, error: poolSettingsError } = await supabase
        .from('pool_game_settings')
        .select('*')
        .in('live_game_id', liveGameIds);

      if (poolSettingsError) throw poolSettingsError;

      for (const poolSettings of poolSettingsRows || []) {
        if (poolSettings.live_game_id) {
          poolSettingsByLiveGameId.set(poolSettings.live_game_id, poolSettings as PoolGameSettings);
        }
      }
    }

    return (data || []).map((game) => ({
      ...game,
      creator_name: profileNameById.get(game.created_by_user_id) || undefined,
      opponent_user_name: game.opponent_user_id
        ? profileNameById.get(game.opponent_user_id) || undefined
        : undefined,
      pool_settings: poolSettingsByLiveGameId.get(game.id),
    })) as LiveGameView[];
  }

  async updateLiveGameScore(
    id: string,
    score1: number,
    score2: number,
    poolSettingsPatch?: Partial<PoolGameSettingsInput>,
    rackHistory?: PlayerSide[]
  ): Promise<void> {
    const payload: Database['public']['Tables']['live_games']['Update'] = {
      score1,
      score2,
      ...(rackHistory ? { rack_history: rackHistory } : {}),
    };

    const { error } = await supabase
      .from('live_games')
      .update(payload)
      .eq('id', id);

    if (error) throw error;

    if (poolSettingsPatch && Object.keys(poolSettingsPatch).length > 0) {
      const poolPayload: Database['public']['Tables']['pool_game_settings']['Update'] = {
        ...(poolSettingsPatch.pool_type !== undefined ? { pool_type: poolSettingsPatch.pool_type } : {}),
        ...(poolSettingsPatch.break_rule !== undefined ? { break_rule: poolSettingsPatch.break_rule } : {}),
        ...(poolSettingsPatch.first_breaker_side !== undefined
          ? { first_breaker_side: poolSettingsPatch.first_breaker_side }
          : {}),
        ...(poolSettingsPatch.current_breaker_side !== undefined
          ? { current_breaker_side: poolSettingsPatch.current_breaker_side }
          : {}),
        ...(poolSettingsPatch.last_rack_winner_side !== undefined
          ? { last_rack_winner_side: poolSettingsPatch.last_rack_winner_side }
          : {}),
      };

      const { error: poolSettingsError } = await supabase
        .from('pool_game_settings')
        .update(poolPayload)
        .eq('live_game_id', id);

      if (poolSettingsError) throw poolSettingsError;
    }
  }

  async sendLiveGameTaunt(
    liveGameId: string,
    recipientUserId: string,
    emojis: string[],
    streak: number
  ): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { error } = await supabase.from('live_game_taunts').insert({
      live_game_id: liveGameId,
      sender_user_id: user.id,
      recipient_user_id: recipientUserId,
      emojis,
      streak,
    });

    if (error) throw error;
  }

  async deleteLiveGame(id: string): Promise<void> {
    const { error } = await supabase
      .from('live_games')
      .delete()
      .eq('id', id);

    if (error) throw error;
  }

  async completeLiveGame(id: string): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { data: liveGame, error: liveGameError } = await supabase
      .from('live_games')
      .select('*')
      .eq('id', id)
      .single();

    if (liveGameError) throw liveGameError;
    if (!liveGame) throw new Error('Live game not found');

    const isCreator = liveGame.created_by_user_id === user.id;
    const isOpponent = liveGame.opponent_user_id === user.id;
    if (!isCreator && !isOpponent) {
      throw new Error('Only game participants can save the final score');
    }
    if (!isGameType(liveGame.game)) {
      throw new Error(`Unsupported live game type: ${liveGame.game}`);
    }

    // scores.score is "<saver>-<their opponent>". live_games.score1 is creator side,
    // score2 is opponent side — flip when the opponent is saving.
    const saverScore = isCreator ? liveGame.score1 : liveGame.score2;
    const opposingScore = isCreator ? liveGame.score2 : liveGame.score1;
    const opponentUserIdForScore = isCreator
      ? liveGame.opponent_user_id || undefined
      : liveGame.created_by_user_id;
    const opponentNameForScore = isCreator && !liveGame.opponent_user_id
      ? liveGame.opponent_name
      : null;
    const rackHistoryForScore = (liveGame.rack_history ?? []).map((side): PlayerSide =>
      isCreator === (side === 'player1') ? 'player1' : 'player2'
    );

    const createdScore = await this.createScore(
      liveGame.game,
      opponentNameForScore,
      `${saverScore}-${opposingScore}`,
      liveGame.date,
      opponentUserIdForScore,
      rackHistoryForScore,
      liveGame.rack_times
    );

    if (isPoolGameType(liveGame.game)) {
      const { error: poolSettingsTransferError } = await supabase
        .from('pool_game_settings')
        .update({
          score_id: createdScore.id,
          live_game_id: null,
        })
        .eq('live_game_id', id);

      if (poolSettingsTransferError) throw poolSettingsTransferError;
    }

    await this.deleteLiveGame(id);
  }

  subscribeToLiveGames(onChange: () => void | Promise<void>, onStatusChange?: (connected: boolean) => void): () => void {
    let hasConnected = false;

    const channel = supabase
      .channel(`live-games-${Math.random().toString(36).slice(2)}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'live_games' },
        () => {
          void onChange();
        }
      )
      .subscribe((status) => {
        // Fix 2: Detect reconnection and refetch on recovery
        if (status === 'SUBSCRIBED') {
          onStatusChange?.(true);
          if (hasConnected) {
            // We've reconnected after being disconnected
            void onChange();
          }
          hasConnected = true;
        } else if (status === 'CLOSED' || status === 'TIMED_OUT' || status === 'CHANNEL_ERROR') {
          onStatusChange?.(false);
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }

  async deleteAccount(): Promise<void> {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error('User not authenticated');

    const { error } = await supabase.rpc('delete_user_account');
    if (error) throw error;
  }
}

export const supabaseDb = new SupabaseDatabaseService();
