package com.cym.testsupport;

import java.util.List;

import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;

public final class LogCapture implements AutoCloseable {
    private final Logger logger;
    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();

    private LogCapture(Class<?> loggerOwner) {
        logger = (Logger) LoggerFactory.getLogger(loggerOwner);
        appender.start();
        logger.addAppender(appender);
    }

    public static LogCapture attach(Class<?> loggerOwner) {
        return new LogCapture(loggerOwner);
    }

    public List<String> messages() {
        return appender.list.stream().map(ILoggingEvent::getFormattedMessage).toList();
    }

    @Override public void close() {
        logger.detachAppender(appender);
        appender.stop();
    }
}
