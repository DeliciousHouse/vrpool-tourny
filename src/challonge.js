import axios from "axios";

const BASE = "https://api.challonge.com/v1";

export function challongeClient({ username, apiKey }) {
  const auth = { username, password: apiKey }; // HTTP basic auth supported
  const http = axios.create({ baseURL: BASE, auth });

  return {
    async getTournament(tournament) {
      const res = await http.get(`/tournaments/${tournament}.json`);
      return res.data.tournament;
    },

    async resetTournament(tournament) {
      await http.post(`/tournaments/${tournament}/reset.json`);
    },

    async createParticipant(tournament, name) {
      const res = await http.post(`/tournaments/${tournament}/participants.json`, {
        participant: { name }
      });
      return res.data.participant;
    },

    async startTournament(tournament) {
      await http.post(`/tournaments/${tournament}/start.json`);
    },

    async listMatches(tournament) {
      const res = await http.get(`/tournaments/${tournament}/matches.json`);
      return res.data.map(x => x.match);
    },

    async updateMatch(tournament, matchId, scoresCsv, winnerId) {
      const res = await http.put(`/tournaments/${tournament}/matches/${matchId}.json`, {
        match: { scores_csv: scoresCsv, winner_id: winnerId }
      });
      return res.data.match;
    },

    async listParticipants(tournament) {
      const res = await http.get(`/tournaments/${tournament}/participants.json`);
      return res.data.map(x => x.participant);
    },

    async deleteParticipant(tournament, participantId) {
      await http.delete(`/tournaments/${tournament}/participants/${participantId}.json`);
    }
  };
}
