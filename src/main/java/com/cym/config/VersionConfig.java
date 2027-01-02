package com.cym.config;

import java.io.File;
import java.io.FileReader;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.util.Properties;

import org.apache.maven.model.Model;
import org.apache.maven.model.io.xpp3.MavenXpp3Reader;
import org.codehaus.plexus.util.xml.pull.XmlPullParserException;
import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Version;
import com.cym.utils.GithubReleaseFetcher;
import com.cym.utils.ReleaseVersion;
import com.cym.utils.SystemTool;

import cn.hutool.core.util.StrUtil;

@Component
public class VersionConfig {
	Logger logger = LoggerFactory.getLogger(VersionConfig.class);

	public static final String LATEST_URL = "https://api.github.com/repos/elf-express/nginxWebUI/releases/latest";

	/** 換掉查新版的網址，只給測試與試車用；空的就查正式的 Release */
	@Inject("${project.releaseUrl:}")
	String releaseUrl;

	volatile Version newVersion;

	public String currentVersion;

	@Init
	public void afterInjection() {
		// 获取版本号
		try {
			currentVersion = getFromPom();
		} catch (Exception e) {
			logger.info(e.getMessage(), e);
		}
		// 平常等每天 0 點的排程；測試不能等
		if (StrUtil.isNotBlank(releaseUrl)) {
			checkVersion();
		}
	}

	public Version getNewVersion() {
		return newVersion;
	}

	String fetchLatest() {
		return GithubReleaseFetcher.fetch(StrUtil.isBlank(releaseUrl) ? LATEST_URL : releaseUrl);
	}

	public void checkVersion() {
		try {
			ReleaseVersion.Release release = ReleaseVersion.parse(fetchLatest());
			if (release != null) {
				newVersion = ReleaseVersion.toNewVersion(release, currentVersion);
				return;
			}
		} catch (RuntimeException e) {
			// 失敗保留上一次成功的結果，不記錄回應或例外內容。
		}
		logger.info("版本檢查失敗");
	}

	public String getFromPom() throws IOException, XmlPullParserException {

		// 查看jar包里面pom.properties版本号
		String jarPath = VersionConfig.class.getProtectionDomain().getCodeSource().getLocation().getFile();
		jarPath = java.net.URLDecoder.decode(jarPath, "UTF-8");
		try {
			URL url = new URL("jar:file:" + jarPath + "!/META-INF/maven/com.cym/nginxWebUI/pom.properties");
			InputStream inputStream = url.openStream();
			Properties properties = new Properties();
			properties.load(inputStream);
			String version = properties.getProperty("version");
			return version;
		} catch (Exception e) {
			// 开发过程中查看pom.xml版本号
			MavenXpp3Reader reader = new MavenXpp3Reader();
			String basePath = Thread.currentThread().getContextClassLoader().getResource("").getPath();
			if (SystemTool.isWindows() && basePath.startsWith("/")) {
				basePath = basePath.substring(1);
			}
			if (basePath.indexOf("/target/") != -1) {
				basePath = basePath.substring(0, basePath.indexOf("/target/"));
			}
			Model model = reader.read(new FileReader(new File(basePath, "pom.xml")));
			String version = model.getVersion();
			return version;
		}

	}
}
