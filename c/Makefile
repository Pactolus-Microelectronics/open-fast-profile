# SPDX-License-Identifier: Apache-2.0
# make            the program ofp
# make check      our own tests, then all cases of the suite
# make fuzz       200,000 random inputs; other numbers with COUNT=... SEED=...
# make firmware   the library alone, freestanding; "nm" then lists the outside functions it needs
# make clean      deletes what the others have made
#
# CC=clang        another compiler
# SANITIZE=1      stop at a wrong memory access or at undefined behaviour (on Windows only Clang)
# SANITIZE=trap   only undefined behaviour, but needs no extra library
# Run "make clean" before you change one of these.
#
# It needs a C compiler, and Python for check and clean. It needs no Unix tools.
# On Windows it is called mingw32-make.
# For Arm:        make firmware CC=arm-none-eabi-gcc NM=arm-none-eabi-nm ARCH="-mcpu=cortex-m4 -mthumb"

CC       = gcc
NM       = nm
CFLAGS   = -O2 -g
WARN     = -std=c99 -Wall -Wextra -Wpedantic -Wconversion -Wshadow -Werror
ARCH     =
COUNT    = 200000
SEED     = 1
SUITE    = ../suite
SANITIZE =

ifeq ($(OS),Windows_NT)
PYTHON = python
EXE    = .exe
else
PYTHON = python3
EXE    =
endif

ifeq ($(SANITIZE),1)
CHECKS = -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer
ifeq ($(OS),Windows_NT)
# The address sanitizer is a DLL in a folder of Clang. Without it no program would even start.
export PATH := $(shell $(CC) -print-resource-dir)/lib/windows;$(PATH)
endif
endif
ifeq ($(SANITIZE),trap)
CHECKS = -fsanitize=undefined -fsanitize-trap=undefined
endif

BUILD = $(CC) $(WARN) $(CFLAGS) $(CHECKS)

all: ofp$(EXE)

ofp$(EXE): main.c ofp.c ofp.h
	$(BUILD) main.c ofp.c -o $@

fuzzer$(EXE): fuzz.c ofp.c ofp.h
	$(BUILD) fuzz.c ofp.c -o $@

# Our own tests come first. They ask for exit code 2 after a refusal. The suite takes every code from 1 to 255,
# so a program that fails with such a code would pass each case that has to be refused.
check: ofp$(EXE)
	$(PYTHON) test_ofp.py ./ofp$(EXE)
	$(PYTHON) $(SUITE)/run.py -- ./ofp$(EXE)

fuzz: fuzzer$(EXE)
	./fuzzer$(EXE) $(COUNT) $(SEED) $(SUITE)/card-a.hex $(SUITE)/card-b.hex $(wildcard $(SUITE)/*/*.*)

firmware: ofp.c ofp.h
	$(CC) $(WARN) $(ARCH) -Os -ffreestanding -c ofp.c -o ofp-firmware.o
	$(NM) -u ofp-firmware.o

# Python, because Windows has no "rm". The names are spelled out: ofp.* would also be the source.
MADE = ofp ofp.exe ofp.pdb ofp.ilk ofp.exp ofp.lib fuzzer fuzzer.exe fuzzer.pdb fuzzer.ilk \
       fuzzer.exp fuzzer.lib ofp-firmware.o
clean:
	$(PYTHON) -c "import os, sys; [os.remove(f) for f in sys.argv[1:] if os.path.exists(f)]" $(MADE)

ifneq ($(EXE),)
ofp: ofp$(EXE)
fuzzer: fuzzer$(EXE)
.PHONY: ofp fuzzer
endif
.PHONY: all check fuzz firmware clean
