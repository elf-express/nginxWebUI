package com.cym.upgrade;

import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** 升版進度，也是 socket 的回應。refused 與 healthy 只在回應出現，不寫進檔案。 */
public class UpgradeProgress {
	public static final String FILE = "progress.json";
	private static final int MAX_BYTES = 65536;
	private static final Pattern TEMPORARY = Pattern
			.compile("(?:" + Pattern.quote(FILE) + "|" + Pattern.quote(UpgradeClient.SOCKET) + ")\\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.tmp");

	public enum Phase {
		idle, preparing, prepared, executing, executed, rollingBack, selfReplacing, done
	}

	public enum Result {
		stopped, rolledBack, failed, success
	}

	public Phase phase = Phase.idle;
	public String jobId;
	public String from;
	public String to;
	/** 進行中是 null。 */
	public Result result;
	public String failedStep;
	public String reason;
	public List<String> warnings = new ArrayList<>();
	public String backupPath;
	/** epoch 毫秒 */
	public long updatedAt;

	public String refused;
	public Boolean healthy;

	/** 沒有檔案回 idle；檔案壞掉丟例外，不當成沒有作業。資料夾與 nginxwebui 共用，所以不跟隨符號連結。 */
	public static UpgradeProgress read(Path dir) throws IOException {
		Path file = dir.resolve(FILE);
		try {
			if (!Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).isRegularFile()) {
				throw new IOException("upgrade progress is not a regular file");
			}
			try (InputStream input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
				byte[] bytes = input.readNBytes(MAX_BYTES + 1);
				if (bytes.length > MAX_BYTES) {
					throw new IOException("upgrade progress is too big");
				}
				return parse(new String(bytes, StandardCharsets.UTF_8));
			}
		} catch (NoSuchFileException e) {
			return new UpgradeProgress();
		}
	}

	public static UpgradeProgress parse(String json) throws IOException {
		try {
			JSONObject object = JSONUtil.parseObj(json);
			UpgradeProgress progress = new UpgradeProgress();
			progress.phase = Phase.valueOf(object.getStr("phase"));
			progress.jobId = matching(UpgradeRequest.JOB_ID, object.getStr("jobId"));
			progress.from = matching(UpgradeRequest.VERSION, object.getStr("from"));
			progress.to = matching(UpgradeRequest.VERSION, object.getStr("to"));
			progress.result = object.getStr("result") == null ? null : Result.valueOf(object.getStr("result"));
			progress.failedStep = object.getStr("failedStep");
			progress.reason = object.getStr("reason");
			if (object.getJSONArray("warnings") != null) {
				progress.warnings.addAll(object.getJSONArray("warnings").toList(String.class));
			}
			progress.backupPath = object.getStr("backupPath");
			progress.updatedAt = object.getLong("updatedAt", 0L);
			progress.refused = object.getStr("refused");
			progress.healthy = object.getBool("healthy");
			return progress;
		} catch (RuntimeException e) {
			throw new IOException("invalid upgrade progress", e);
		}
	}

	private static String matching(Pattern format, String value) {
		if (value != null && !format.matcher(value).matches()) {
			throw new IllegalArgumentException("unexpected format");
		}
		return value;
	}

	/** 先寫暫存檔再改名，讀的人不會看到寫一半的檔。暫存檔一定是自己新建的，不會寫進別人預先放的連結。 */
	void write(Path dir) throws IOException {
		Path temp = temporary(dir, FILE);
		try {
			try (FileChannel channel = FileChannel.open(temp, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS)) {
				ByteBuffer buffer = ByteBuffer.wrap(fields().toString().getBytes(StandardCharsets.UTF_8));
				while (buffer.hasRemaining()) {
					channel.write(buffer);
				}
				channel.force(true);
			}
			// nginxwebui 要讀得到，不靠 umask；暫存檔被換成連結時不能改到別的檔
			Files.getFileAttributeView(temp, PosixFileAttributeView.class, LinkOption.NOFOLLOW_LINKS)
					.setPermissions(PosixFilePermissions.fromString("rw-r--r--"));
			Files.move(temp, dir.resolve(FILE), StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException e) {
			Files.deleteIfExists(temp);
			throw e;
		}
	}

	/** 啟動時清掉上次中斷留下的暫存檔：名稱要完全符合 {@link #temporary}，而且只刪一般檔與 socket。 */
	static void removeTemporary(Path dir) throws IOException {
		try (DirectoryStream<Path> files = Files.newDirectoryStream(dir)) {
			for (Path file : files) {
				if (!TEMPORARY.matcher(file.getFileName().toString()).matches()) {
					continue;
				}
				BasicFileAttributes attributes = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
				if (attributes.isRegularFile() || attributes.isOther()) {
					Files.deleteIfExists(file);
				}
			}
		}
	}

	/** 同資料夾裡猜不到的暫存名。 */
	static Path temporary(Path dir, String name) {
		return dir.resolve(name + "." + UUID.randomUUID() + ".tmp");
	}

	/** 回應用的一行 JSON。 */
	public String toJson() {
		return fields().set("refused", refused).set("healthy", healthy).toString();
	}

	UpgradeProgress copy() {
		UpgradeProgress copy = new UpgradeProgress();
		copy.phase = phase;
		copy.jobId = jobId;
		copy.from = from;
		copy.to = to;
		copy.result = result;
		copy.failedStep = failedStep;
		copy.reason = reason;
		copy.warnings = new ArrayList<>(warnings);
		copy.backupPath = backupPath;
		copy.updatedAt = updatedAt;
		copy.refused = refused;
		copy.healthy = healthy;
		return copy;
	}

	private JSONObject fields() {
		return new JSONObject().set("phase", phase.name()).set("jobId", jobId).set("from", from).set("to", to)
				.set("result", result == null ? null : result.name()).set("failedStep", failedStep).set("reason", reason)
				.set("warnings", warnings).set("backupPath", backupPath).set("updatedAt", updatedAt);
	}
}
