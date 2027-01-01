// PC Portal's way into Moonlight: no window of its own, one JSON line on stdout for every step.
#pragma once
#include <QCoreApplication>
#include <QJsonDocument>
#include <QJsonObject>
#include <cstdio>
#include "cli/startstream.h"
#include "cli/pair.h"
#include "cli/quitstream.h"
#include "streaming/session.h"

namespace Headless {

inline void say(const char* event, QJsonObject o = {})
{
    o["event"] = event;
    QByteArray line = QJsonDocument(o).toJson(QJsonDocument::Compact) + "\n";
    fwrite(line.constData(), 1, line.size(), stdout);
    fflush(stdout);
}

inline void fail(const QString& text)
{
    say("failed", {{"text", text}});
    QCoreApplication::exit(1);
}

inline void stream(CliStartStream::Launcher* l, ComputerManager* m)
{
    auto app = QCoreApplication::instance();
    QObject::connect(l, &CliStartStream::Launcher::searchingComputer, app, [] { say("searching"); });
    QObject::connect(l, &CliStartStream::Launcher::searchingApp, app, [] { say("app"); });
    QObject::connect(l, &CliStartStream::Launcher::failed, app, [](QString t) { fail(t); });
    QObject::connect(l, &CliStartStream::Launcher::appQuitRequired, app, [l](QString name) {
        say("replacing", {{"name", name}});
        l->quitRunningApp();
    });
    QObject::connect(l, &CliStartStream::Launcher::sessionCreated, app, [app](QString name, Session* s) {
        say("session", {{"name", name}});
        QObject::connect(s, &Session::stageStarting, app, [](QString stage) { say("stage", {{"name", stage}}); });
        QObject::connect(s, &Session::stageFailed, app, [](QString stage, int code, QString ports) {
            say("stageFailed", {{"name", stage}, {"code", code}, {"ports", ports}});
        });
        QObject::connect(s, &Session::connectionStarted, app, [] { say("connected"); });
        QObject::connect(s, &Session::displayLaunchError, app, [](QString t) { say("error", {{"text", t}}); });
        QObject::connect(s, &Session::readyForDeletion, app, [] { say("finished"); QCoreApplication::exit(0); });
        if (!s->initialize(nullptr)) {
            fail("The stream could not be prepared");
            return;
        }
        s->start();
    });
    l->execute(m);
}

inline void pair(CliPair::Launcher* l, ComputerManager* m)
{
    auto app = QCoreApplication::instance();
    QObject::connect(l, &CliPair::Launcher::searchingComputer, app, [] { say("searching"); });
    QObject::connect(l, &CliPair::Launcher::pairing, app, [](QString pc, QString pin) { say("pairing", {{"pc", pc}, {"pin", pin}}); });
    QObject::connect(l, &CliPair::Launcher::failed, app, [](QString t) { fail(t); });
    QObject::connect(l, &CliPair::Launcher::success, app, [] { say("paired"); QCoreApplication::exit(0); });
    l->execute(m);
}

inline void quit(CliQuitStream::Launcher* l, ComputerManager* m)
{
    auto app = QCoreApplication::instance();
    QObject::connect(l, &CliQuitStream::Launcher::quittingApp, app, [] { say("quitting"); });
    QObject::connect(l, &CliQuitStream::Launcher::failed, app, [](QString t) { fail(t); });
    l->execute(m);
}

}
