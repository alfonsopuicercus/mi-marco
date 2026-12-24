#include <gtest/gtest.h>

#include <set>
#include <string>
#include <vector>

extern "C" {
#include "photo_history.h"
}

namespace
{
static_assert(sizeof(photo_history_t) <= 3150, "Keep the history small enough for RTC memory");

class PhotoHistory : public ::testing::Test
{
   protected:
    photo_history_t history{};
    std::set<std::string> missing;
    std::vector<std::string> attempts;
    bool panel_down = false;

    void Visit(const char *path)
    {
        photo_history_visit(&history, path);
    }

    static photo_step_result_t Draw(const char *path, void *ctx)
    {
        auto *frame = static_cast<PhotoHistory *>(ctx);
        frame->attempts.emplace_back(path);
        if (frame->missing.count(path)) {
            return PHOTO_SKIP;
        }
        return frame->panel_down ? PHOTO_STOP : PHOTO_SHOWN;
    }

    bool Step(int dir)
    {
        attempts.clear();
        return photo_history_step(&history, dir, Draw, this);
    }

    void Expect(int dir, const std::string &path)
    {
        ASSERT_TRUE(Step(dir));
        ASSERT_FALSE(attempts.empty());
        EXPECT_EQ(attempts.back(), path);
    }
};

TEST_F(PhotoHistory, EmptyAndSinglePhotoDoNotRefreshOrWrap)
{
    Visit(nullptr);
    EXPECT_TRUE(photo_history_empty(&history));
    EXPECT_FALSE(Step(-1));
    EXPECT_FALSE(Step(1));
    Visit("a");
    Visit("a");
    EXPECT_FALSE(photo_history_empty(&history));
    EXPECT_FALSE(Step(-1));
    EXPECT_TRUE(attempts.empty());
    EXPECT_FALSE(Step(1));
    EXPECT_TRUE(attempts.empty());
}

TEST_F(PhotoHistory, WalksBothWaysInActualDisplayOrderAcrossSleep)
{
    Visit("b");
    Visit("a");
    Visit("c");
    Expect(-1, "a");
    auto retained = history;
    history = {};
    history = retained;
    Visit("a");  // restoring the panel leaves the forward branch intact
    Expect(-1, "b");
    EXPECT_FALSE(Step(-1));
    Expect(1, "a");
    Expect(1, "c");
    EXPECT_FALSE(Step(1));
    EXPECT_FALSE(Step(0));
    EXPECT_FALSE(Step(-2));
}

TEST_F(PhotoHistory, NewDrawPrunesOnlyTheForwardBranch)
{
    Visit("a");
    Visit("b");
    Visit("c");
    Expect(-1, "b");
    Visit("d");
    EXPECT_FALSE(Step(1));
    Expect(-1, "b");
    Expect(-1, "a");
    Expect(1, "b");
    Expect(1, "d");
}

TEST_F(PhotoHistory, SkipsDeletedAndRepeatedCurrentImageOnBothPasses)
{
    for (auto path : {"a", "b", "missing", "b", "c"}) {
        Visit(path);
    }
    missing.insert("missing");
    Expect(-1, "b");
    Expect(-1, "a");
    EXPECT_EQ(attempts, (std::vector<std::string>{"missing", "a"}));
    Expect(1, "b");
    Expect(1, "c");
    EXPECT_EQ(attempts, (std::vector<std::string>{"missing", "c"}));
}

TEST_F(PhotoHistory, PanelFailureOrNoCandidateDoesNotAdvance)
{
    Visit("a");
    Visit("b");
    Visit("c");
    Visit("d");
    missing.insert("c");
    panel_down = true;
    EXPECT_FALSE(Step(-1));
    EXPECT_EQ(attempts, (std::vector<std::string>{"c", "b"}));
    panel_down = false;
    missing = {"a", "b", "c"};
    EXPECT_FALSE(Step(-1));
    missing.clear();
    Expect(-1, "c");
}

TEST_F(PhotoHistory, ExternalAndLongPathsCanStepBackWithoutPlayingATruncatedPath)
{
    const std::string valid(PHOTO_HISTORY_PATH_MAX - 1, 'a');
    Visit("first");
    Visit(valid.c_str());
    Visit("later");
    Expect(-1, valid);
    Visit(nullptr);
    EXPECT_FALSE(Step(1));
    Expect(-1, valid);
    Visit((valid + "x").c_str());
    EXPECT_FALSE(Step(1));
    Expect(-1, valid);
    Expect(-1, "first");
    Expect(1, valid);
    EXPECT_FALSE(Step(1));
}

TEST_F(PhotoHistory, AllOccurrencesFollowMoveIncludingTheCurrentOne)
{
    Visit("old");
    Visit("middle");
    Visit("old");
    photo_history_move(&history, "old", "new");
    Expect(-1, "middle");
    Expect(-1, "new");
    Expect(1, "middle");
    Expect(1, "new");
    const std::string too_long(PHOTO_HISTORY_PATH_MAX, 'x');
    photo_history_move(&history, "new", too_long.c_str());
    Expect(-1, "middle");
    EXPECT_FALSE(Step(-1));
    EXPECT_TRUE(attempts.empty());
    EXPECT_FALSE(Step(1));
    EXPECT_TRUE(attempts.empty());
    photo_history_move(&history, "middle", nullptr);
    EXPECT_TRUE(photo_history_empty(&history));
}

TEST_F(PhotoHistory, RetainsMostRecentSixteenDistinctConsecutiveDraws)
{
    for (int i = 0; i < 80; ++i) {
        Visit(std::to_string(i).c_str());
        Visit(std::to_string(i).c_str());
    }
    for (int i = 78; i >= 64; --i) {
        Expect(-1, std::to_string(i));
    }
    EXPECT_FALSE(Step(-1));
    for (int i = 65; i <= 79; ++i) {
        Expect(1, std::to_string(i));
    }
    EXPECT_FALSE(Step(1));
}
}  // namespace
