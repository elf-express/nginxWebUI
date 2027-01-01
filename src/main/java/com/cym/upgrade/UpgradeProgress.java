package com.cym.upgrade;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;

import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/** 升版進度，也是 socket 的回應。refused 與 healthy 只在回應出現，不寫進檔案。 */
public class UpgradeProgress {
	public static final String FILE = "progress.json";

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

	/** 沒有檔案回 idle；檔案壞掉丟例外，不當成沒有作業。 */
	public static UpgradeProgress read(Path dir) throws IOException {
		try {
			return parse(Files.readString(dir.resolve(FILE)));
		} catch (NoSuchFileException e) {
			return new UpgradeProgress();
		}
	}

	public static UpgradeProgress parse(String json) throws IOException {
		try {
			JSONObject object = JSONUtil.parseObj(json);
			UpgradeProgress progress = new UpgradeProgress();
			progress.phase = Phase.valueOf(object.getStr("phase"));
			progress.jobId = object.getStr("jobId");
			progress.from = object.getStr("from");
			progress.to = object.getStr("to");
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

	/** 先寫暫存檔再改名，讀的人不會看到寫一半的檔。 */
	void write(Path dir) throws IOException {
		Path temp = dir.resolve(FILE + ".tmp");
		try (FileChannel channel = FileChannel.open(temp, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE)) {
			ByteBuffer buffer = ByteBuffer.wrap(fields().toString().getBytes(StandardCharsets.UTF_8));
			while (buffer.hasRemaining()) {
				channel.write(buffer);
			}
			channel.force(true);
		}
		Files.move(temp, dir.resolve(FILE), StandardCopyOption.ATOMIC_MOVE);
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
