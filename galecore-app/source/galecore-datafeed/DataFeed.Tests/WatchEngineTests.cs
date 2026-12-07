using DataFeed.Application.App.Watch;
using Xunit;

namespace DataFeed.Tests
{
    /// <summary>WS-0118: reglas del trader evaluadas por dato, sin sondeo.</summary>
    public class WatchEngineTests
    {
        private static readonly DateTime Open = new(2026, 12, 7, 14, 30, 0, DateTimeKind.Utc);
        private static readonly WatchSession Monday = new(Open, Open.AddHours(6.5));

        private static WatchEngine With(params WatchRule[] rules)
        {
            var e = new WatchEngine();
            e.Replace("demo", rules, new[] { Monday });
            return e;
        }

        [Fact]
        public void Price_below_fires_once_and_stops_watching()
        {
            var e = With(new WatchRule("r1", "NVDA", "price", "below", 170));
            Assert.Empty(e.OnValue("NVDA", "price", 171, Open.AddMinutes(1)));
            var fired = e.OnValue("NVDA", "price", 169.8, Open.AddMinutes(2));
            Assert.Single(fired);
            Assert.Equal(("demo", "rule_met", "r1", 169.8), (fired[0].User, fired[0].Kind, fired[0].RuleId, fired[0].Value));
            Assert.Empty(e.OnValue("NVDA", "price", 160, Open.AddMinutes(3)));
            Assert.Empty(e.Symbols("price"));
        }

        [Fact]
        public void Outside_the_session_a_tick_does_not_count()
        {
            var e = With(new WatchRule("r1", "SPY", "price", "above", 700));
            Assert.Empty(e.OnValue("SPY", "price", 710, Open.AddMinutes(-5)));
            Assert.Empty(e.OnValue("SPY", "price", 710, Monday.CloseUtc));
            Assert.Single(e.OnValue("SPY", "price", 710, Open));
        }

        [Fact]
        public void Day_summary_counts_readings_and_keeps_the_nearest()
        {
            var e = With(new WatchRule("r1", "NVDA", "price", "below", 170));
            e.OnValue("NVDA", "price", 175, Open.AddMinutes(1));
            e.OnValue("NVDA", "price", 172.4, Open.AddMinutes(2));
            e.OnValue("NVDA", "price", 174, Open.AddMinutes(3));
            var day = Assert.Single(e.TakeDay("demo"));
            Assert.Equal((3, 172.4, Open.AddMinutes(2)), (day.Readings, day.Nearest!.Value, day.NearestAt!.Value));
            Assert.Equal(0, Assert.Single(e.TakeDay("demo")).Readings);
        }

        [Fact]
        public void Timed_reminder_wakes_at_its_time()
        {
            var e = With(new WatchRule("d1", "", "date", "above", 0, Open.AddHours(2)));
            Assert.Equal(Open, e.NextWake(Open.AddMinutes(-10)));
            Assert.Equal(Open.AddHours(2), e.NextWake(Open.AddMinutes(1)));
            Assert.Empty(e.Due(Open.AddHours(1)));
            Assert.Equal("d1", Assert.Single(e.Due(Open.AddHours(2))).RuleId);
            Assert.Empty(e.Users());
        }

        [Fact]
        public void Without_rules_there_is_nothing_to_watch_nor_subscribe()
        {
            var e = new WatchEngine();
            Assert.Empty(e.Symbols("price"));
            Assert.Null(e.NextWake(Open));
            Assert.Empty(e.OnValue("SPY", "price", 1, Open, requireSession: false));
        }

        [Fact]
        public void Replace_is_per_user_and_drops_invalid_rules()
        {
            var e = With(new WatchRule("r1", "SPY", "price", "above", 700));
            e.Replace("otro", new[] { new WatchRule("r2", "SPY", "price", "sideways", 1), new WatchRule("r3", "QQQ", "gamma_zero", "below", 500) });
            Assert.Single(e.RulesOf("demo"));
            Assert.Equal("r3", Assert.Single(e.RulesOf("otro")).Id);
            Assert.Single(e.Symbols(WatchEngine.GexMetrics));
            e.Replace("demo", Array.Empty<WatchRule>());
            Assert.Empty(e.Symbols("price"));
        }

        [Fact]
        public void Gex_metric_uses_its_own_number()
        {
            var e = With(new WatchRule("g1", "SPX", "call_wall", "above", 6000));
            Assert.Empty(e.OnValue("SPX", "price", 6100, Open.AddMinutes(1)));
            Assert.Single(e.OnValue("SPX", "call_wall", 6050, Open.AddMinutes(1)));
        }


        [Fact]
        public void Evaluation_rule_is_kept_by_instance_and_never_read_as_a_number()
        {
            var e = With(new WatchRule("e1", "inst-1", "evaluation", "above", 0));
            Assert.True(e.HasEvaluationRule("inst-1"));
            Assert.False(e.HasEvaluationRule("inst-2"));
            Assert.Empty(e.Symbols("price"));
            Assert.Empty(e.TakeDay("demo"));
        }

        [Fact]
        public void Times_from_json_are_compared_in_utc_whatever_the_machine_zone()
        {
            var json = "{\"rules\":[{\"id\":\"d1\",\"symbol\":\"\",\"metric\":\"date\",\"condition\":\"above\",\"threshold\":0,"
                     + "\"dueAt\":\"2026-12-07T15:00:00+00:00\"}],\"sessions\":[{\"openUtc\":\"2026-12-07T14:30:00+00:00\","
                     + "\"closeUtc\":\"2026-12-07T21:00:00+00:00\"}]}";
            var body = System.Text.Json.JsonSerializer.Deserialize<Body>(json,
                new System.Text.Json.JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;
            var e = new WatchEngine();
            e.Replace("demo", body.Rules, body.Sessions);
            Assert.True(e.InSession(new DateTime(2026, 12, 7, 14, 31, 0, DateTimeKind.Utc)));
            Assert.Empty(e.Due(new DateTime(2026, 12, 7, 14, 59, 0, DateTimeKind.Utc)));
            Assert.Single(e.Due(new DateTime(2026, 12, 7, 15, 0, 0, DateTimeKind.Utc)));
        }

        [Fact]
        public void Two_traders_with_the_same_rule_keep_their_own_day()
        {
            var e = With(new WatchRule("r1", "SPY", "price", "below", 700));
            e.Replace("otro", new[] { new WatchRule("r1", "SPY", "price", "below", 700) });
            e.OnValue("SPY", "price", 710, Open.AddMinutes(1));
            Assert.Equal(1, e.TakeDay("demo").Single().Readings);
            Assert.Equal(1, e.TakeDay("otro").Single().Readings);
            Assert.Equal(new[] { "demo", "otro" }, e.UsersWith("spy", "price").OrderBy(u => u));
            Assert.Empty(e.UsersWith("SPY", "gamma_zero"));
        }

        [Fact]
        public void Knows_the_open_of_the_current_session_and_the_last_close()
        {
            var e = With();
            Assert.Equal(Open, e.SessionOpen(Open.AddHours(1)));
            Assert.Null(e.SessionOpen(Open.AddHours(-1)));
            Assert.Equal(Monday.CloseUtc, e.LastKnownClose());
            Assert.Null(new WatchEngine().LastKnownClose());
        }

        private sealed record Body(List<WatchRule> Rules, List<WatchSession> Sessions);
    }
}
