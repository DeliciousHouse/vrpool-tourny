import { REST, Routes, SlashCommandBuilder } from "discord.js";

export async function registerCommands({ token, guildId, clientId }) {
  const commands = [
    new SlashCommandBuilder()
      .setName("register")
      .setDescription("Register as a solo player (free tier).")
      .addStringOption(o => o.setName("mp_name").setDescription("Your Miracle Pool name (optional)").setRequired(false)),

    new SlashCommandBuilder()
      .setName("unregister")
      .setDescription("Remove yourself from registration."),

    new SlashCommandBuilder()
      .setName("report")
      .setDescription("Report a match result (race to 3).")
      .addIntegerOption(o => o.setName("match_id").setDescription("Challonge match id").setRequired(true))
      .addStringOption(o => o.setName("winner").setDescription("winner side: A or B").setRequired(true).addChoices(
        { name: "A", value: "A" }, { name: "B", value: "B" }
      ))
      .addStringOption(o => o.setName("score").setDescription("Format: 3-0, 3-1, 3-2").setRequired(true))
  ].map(c => c.toJSON());

  const rest = new REST({ version: "10" }).setToken(token);
  await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
}
