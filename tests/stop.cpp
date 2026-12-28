// Only exercise the production signal implementation on disposable children
// created here. There is deliberately no PID or target argument to this binary.
#include "../native/stop.h"
#include "../native/process.hpp"
#include <cassert>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <signal.h>
#include <sys/wait.h>
#include <thread>

using namespace canopy::process;
struct Fixture {
    int pid = 0;
    string key;
    explicit Fixture(bool ignore = false, unsigned lifetimeSeconds = 12) {
        int ready[2];
        assert(pipe(ready) == 0);
        pid = fork();
        assert(pid >= 0);
        if (pid == 0) {
            close(ready[0]);
            signal(SIGTERM, ignore ? SIG_IGN : SIG_DFL);
            alarm(lifetimeSeconds);
            if (write(ready[1], "R", 1) != 1)
                _exit(3);
            close(ready[1]);
            for (;;)
                pause();
        }
        close(ready[1]);
        char result;
        assert(read(ready[0], &result, 1) == 1 && result == 'R');
        close(ready[0]);
        Instance proc;
        assert(pid > 1 && proc.load(pid) && proc.b.pbi_ppid == (unsigned)getpid());
        key = proc.key;
    }
    void wait(int expected) {
        int status = 0;
        assert(waitpid(pid, &status, 0) == pid);
        assert(WIFSIGNALED(status) && WTERMSIG(status) == expected);
    }
    void alive() const {
        int status = 0;
        assert(waitpid(pid, &status, WNOHANG) == 0);
    }
};
int main() {
    assert(guard(1, 0, 0, true, "/sbin/launchd", false) == System);
    assert(guard(71, getuid() + 1, 0, true, "/bin/sleep", false) == Foreign);
    assert(guard(71, getuid(), 0, true, "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder",
                 false) != Allowed);
    assert(guard(71, getuid(), 0, true, "/bin/sleep", true) == Canopy);
    assert(guard(71, getuid(), PROC_FLAG_PSUGID, true, "/bin/sleep", false) != Allowed);
    assert(!canopy_prepare_stop(-1, "x", 1));
    assert(!canopy_prepare_stop(0, "x", 1));
    assert(!canopy_prepare_stop(1, "x", 0));
    Instance self;
    assert(self.load(getpid()));
    assert(!canopy_prepare_stop(getpid(), self.key.c_str(), 1));
    Fixture a;
    Fixture b(true);
    assert(!canopy_prepare_stop(a.pid, b.key.c_str(), 0));
    assert(!canopy_prepare_stop(a.pid, (a.key + "1").c_str(), 1));
    assert(!canopy_prepare_stop(a.pid, a.key.c_str(), 9));
    auto cancel = canopy_prepare_stop(a.pid, a.key.c_str(), 1);
    assert(cancel && canopy_stop_path(cancel));
    canopy_discard_stop(cancel);
    a.alive();
    auto term = canopy_prepare_stop(a.pid, a.key.c_str(), 0);
    auto stale = canopy_prepare_stop(a.pid, a.key.c_str(), 1);
    assert(term && stale);
    assert(canopy_original_ended(term) == 0);
    assert(canopy_submit_stop(term) == 0);
    a.wait(SIGTERM);
    assert(canopy_original_ended(term) == 1);
    assert(canopy_submit_stop(term) != 0);
    assert(canopy_submit_stop(stale) == ESRCH);
    canopy_discard_stop(stale);
    canopy_discard_stop(term);
    auto ignored = canopy_prepare_stop(b.pid, b.key.c_str(), 0);
    assert(ignored && !canopy_submit_stop(ignored));
    usleep(120000);
    b.alive();
    assert(canopy_original_ended(ignored) == 0 && canopy_submit_stop(ignored) != 0);
    canopy_discard_stop(ignored);
    auto force = canopy_prepare_stop(b.pid, b.key.c_str(), 1);
    assert(force && !canopy_submit_stop(force));
    b.wait(SIGKILL);
    assert(canopy_original_ended(force) == 1);
    canopy_discard_stop(force);
    // The optional slower check waits out the actual production limit. No
    // application clock, user PID, native sheet or signal policy is replaced.
    if (getenv("CANOPY_TEST_STOP_EXPIRY")) {
        Fixture delayed(false, 150);
        auto expired = canopy_prepare_stop(delayed.pid, delayed.key.c_str(), 1);
        assert(expired);
        std::this_thread::sleep_for(std::chrono::seconds(91));
        assert(canopy_submit_stop(expired) == ETIMEDOUT);
        assert(canopy_submit_stop(expired) == EINVAL);
        canopy_discard_stop(expired);
        delayed.alive();
        auto release = canopy_prepare_stop(delayed.pid, delayed.key.c_str(), 0);
        assert(release && canopy_submit_stop(release) == 0);
        delayed.wait(SIGTERM);
        canopy_discard_stop(release);
        puts("Process controls · 90-second expiry and reuse refused, disposable process remained alive.");
    }
    puts("Process controls · cancel, protected, mismatched, TERM, exited, stale, spent, ignored and KILL "
         "passed.");
}
