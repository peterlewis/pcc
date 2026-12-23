# pccd — builds on macOS (clang + IOKit) and Linux (gcc/clang, no dependencies).
CFLAGS ?= -O2 -Wall -Wextra
UNAME  := $(shell uname -s)
# Stamp the build with the short git hash (when in a repo) for a traceable /health version.
# A "-dirty" suffix on uncommitted tracked changes keeps /health honest (untracked clutter is ignored).
GIT_HASH := $(shell H=$$(git rev-parse --short HEAD 2>/dev/null) && { git diff-index --quiet HEAD -- 2>/dev/null || H=$$H-dirty; }; echo $$H)
ifneq ($(GIT_HASH),)
CFLAGS += -DPCCD_GIT=\"$(GIT_HASH)\"
endif
ifeq ($(UNAME),Darwin)
LDLIBS = -framework IOKit -framework CoreFoundation
else
LDLIBS = -lm
endif

pccd: pccd.c
	$(CC) $(CFLAGS) -o $@ pccd.c $(LDLIBS)
	./pccd -t

# Every end-to-end test in test/: a stand-in clock, temporary folders and a free port each, so they can all
# run at once and none touches the real clock, its drive or a running pccd. `make -j8 test` is quickest.
TESTS := $(notdir $(wildcard test/*_test.py))
test: $(TESTS:%=run-%)
	@echo "all tests pass"
run-%: pccd
	@o=$$(python3 test/$* ./pccd 2>&1) && echo "pass  $*" || { echo "$$o"; echo "FAIL  $*"; exit 1; }
.PHONY: test

install: pccd
	install -m 755 pccd /usr/local/bin/pccd
	@echo "installed /usr/local/bin/pccd — see README.md for the chrony refclock line"

clean:
	rm -f pccd
